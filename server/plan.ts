import { randomUUID } from "node:crypto";
import { z } from "zod";
import { removeTask, type Task, type TaskStore } from "./task-store.ts";

const date = z.iso.date();
const deadline = z.union([
  date,
  z
    .string()
    .regex(/^\d{4}-\d{2}-\d{2}T(?:[01]\d|2[0-3]):[0-5]\d$/)
    .refine((value) => date.safeParse(value.slice(0, 10)).success),
]);
const title = z.string().trim().min(1).max(200);
const ref = z.string().min(1);
const fields = {
  due: deadline.nullable().optional(),
  priority: z.enum(["特别重要", "重要", "普通"]).optional(),
  minutes: z.number().int().positive().nullable().optional(),
  parentId: ref.nullable().optional(),
};
const changes = z
  .strictObject({ title: title.optional(), done: z.boolean().optional(), ...fields })
  .refine((value) => Object.keys(value).length > 0);
const list = z.strictObject({
  action: z.literal("list"),
  filter: z.enum(["all", "pending", "done"]).default("all"),
  on: date.optional(),
  before: deadline.optional(),
  parentId: ref.optional(),
});
export const planSchema = z.union([
  z.strictObject({ question: z.string().trim().min(1) }),
  z.strictObject({
    actions: z
      .array(
        z.discriminatedUnion("action", [
          z.strictObject({
            action: z.literal("create"),
            title,
            key: z
              .string()
              .regex(/^@\w+$/)
              .optional(),
            ...fields,
          }),
          z.strictObject({ action: z.literal("update"), id: ref, changes }),
          z.strictObject({ action: z.literal("delete"), id: ref }),
          list,
        ]),
      )
      .min(1),
  }),
]);

function describe(task: Task, tasks: Task[]) {
  const parent = tasks.find((item) => item.id === task.parentId);
  return [
    task.title,
    parent && "上级：" + parent.title,
    task.due && "截止：" + String(task.due).replace("T", " "),
    "优先级：" + (typeof task.priority === "string" ? task.priority : "普通"),
    task.minutes && "预计 " + task.minutes + " 分钟",
  ]
    .filter(Boolean)
    .join(" · ");
}

function matches(task: Task, query: z.infer<typeof list>) {
  if ((query.filter === "done" && !task.done) || (query.filter === "pending" && task.done))
    return false;
  if (!query.on && !query.before) return true;
  if (typeof task.due !== "string") return false;
  if (query.on && task.due.slice(0, 10) !== query.on) return false;
  // A date-only deadline lasts through the end of that day.
  const end = task.due.length === 10 ? task.due + "T23:59:59" : task.due;
  return !query.before || end < query.before;
}

export function executePlan(plan: z.infer<typeof planSchema>, store: TaskStore, snapshot: Task[]) {
  if ("question" in plan) return plan.question;
  return store.transaction((draft) => {
    if (JSON.stringify(draft) !== JSON.stringify(snapshot))
      return "清单刚刚有更新，请重新发送这条消息。";
    const aliases = new Map<string, string>();
    const report: string[] = [];
    function find(reference: string) {
      const id = aliases.get(reference) ?? reference;
      const target = draft.find((item) => item.id === id);
      if (!target) throw new Error("Unknown task reference");
      return target;
    }
    for (const action of plan.actions) {
      if (action.action === "list") {
        const parent = action.parentId && find(action.parentId);
        const items = draft.filter(
          (task) => matches(task, action) && (!parent || task.parentId === parent.id),
        );
        report.push(
          items.length
            ? "你的任务清单：\n" +
                items
                  .map(
                    (task, index) =>
                      index +
                      1 +
                      ". [" +
                      (task.done ? "已完成" : "待办") +
                      "] " +
                      describe(task, draft),
                  )
                  .join("\n")
            : "没有符合条件的任务。",
        );
        continue;
      }
      if (action.action === "delete") {
        const target = find(action.id);
        const count = draft.filter((task) => task.parentId === target.id).length;
        removeTask(draft, target.id);
        report.push("已删除：" + target.title + (count ? "（已保留子任务）" : ""));
        continue;
      }
      const target: Task =
        action.action === "create"
          ? { id: randomUUID(), title: action.title, done: false }
          : find(action.id);
      if (action.action === "create") {
        if (action.key) {
          if (aliases.has(action.key)) throw new Error("Duplicate reference");
          aliases.set(action.key, target.id);
        }
        draft.push(target);
      }
      const values = action.action === "create" ? action : action.changes;
      if (values.parentId) {
        const parent = find(values.parentId);
        const seen = new Set([target.id]);
        let ancestor: Task | undefined = parent;
        while (ancestor) {
          if (seen.has(ancestor.id)) throw new Error("Parent cycle");
          seen.add(ancestor.id);
          const parentId: unknown = ancestor.parentId;
          ancestor = draft.find((task) => task.id === parentId);
        }
        target.parentId = parent.id;
      } else if (values.parentId === null) delete target.parentId;
      for (const field of ["due", "minutes", "priority", "title"] as const) {
        const value = values[field];
        if (value === null) delete target[field];
        else if (value !== undefined) Object.assign(target, { [field]: value });
      }
      let verb = action.action === "create" ? "已添加待办" : "已更新";
      if ("done" in values && values.done !== undefined) {
        target.done = values.done;
        verb = target.done ? "已完成" : "已恢复待办";
      }
      report.push(verb + "：" + describe(target, draft));
    }
    return report.join("\n");
  });
}
