import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import { z } from "zod";

const storedTask = z.looseObject({ id: z.string(), title: z.string(), done: z.boolean() });
const taskList = z.array(storedTask);
export type Task = z.infer<typeof storedTask>;
type TaskChanges = Partial<Pick<Task, "title" | "done">>;

export interface TaskStore {
  list(): Task[];
  create(title: string): Task;
  update(id: string, changes: TaskChanges): Task | undefined;
  remove(id: string): boolean;
  transaction<T>(edit: (draft: Task[]) => T): T;
}

// Children remain accessible as independent tasks when their parent is deleted.
export function removeTask(draft: Task[], id: string) {
  const index = draft.findIndex((item) => item.id === id);
  if (index === -1) return false;
  draft.splice(index, 1);
  for (const child of draft) {
    if (child.parentId === id) delete child.parentId;
  }
  return true;
}

export function createJsonTaskStore(filename: string): TaskStore {
  function list(): Task[] {
    if (!existsSync(filename)) return [];
    return taskList.parse(JSON.parse(readFileSync(filename, "utf8")));
  }

  function transaction<T>(edit: (draft: Task[]) => T): T {
    const draft = list();
    const before = JSON.stringify(draft);
    const result = edit(draft);
    if (JSON.stringify(draft) !== before) {
      mkdirSync(dirname(filename), { recursive: true });
      const temporary = filename + ".tmp";
      writeFileSync(temporary, JSON.stringify(draft, null, 2) + "\n");
      renameSync(temporary, filename);
    }
    return result;
  }

  return {
    list,
    transaction,
    create(title) {
      const task = { id: randomUUID(), title, done: false };
      transaction((draft) => draft.push(task));
      return task;
    },
    update(id, changes) {
      return transaction((draft) => {
        const task = draft.find((item) => item.id === id);
        if (task) Object.assign(task, changes);
        return task;
      });
    },
    remove(id) {
      return transaction((draft) => removeTask(draft, id));
    },
  };
}
