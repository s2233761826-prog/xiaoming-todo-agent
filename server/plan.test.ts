import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";
import { executePlan, planSchema } from "./plan.ts";
import { createJsonTaskStore } from "./task-store.ts";

function setup(t: TestContext) {
  const folder = mkdtempSync(join(tmpdir(), "xiaoming-plan-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const filename = join(folder, "tasks.json");
  const store = createJsonTaskStore(filename);
  return {
    store,
    filename,
    run: (...actions: unknown[]) => executePlan(planSchema.parse({ actions }), store, store.list()),
  };
}

test("混合操作全量生效，引用失败时整批回滚", (t) => {
  const { store, run } = setup(t);
  const chinese = store.create("语文作业");
  const art = store.create("美术作业");
  const math = { action: "create", title: "数学作业" };
  assert.throws(() => run(math, { action: "delete", id: "missing" }));
  assert.equal(store.list().length, 2);
  run(
    math,
    { action: "create", title: "英语作业" },
    { action: "delete", id: chinese.id },
    { action: "update", id: art.id, changes: { done: true } },
  );
  assert.deepEqual(
    store.list().map((item) => [item.title, item.done]),
    [
      ["美术作业", true],
      ["数学作业", false],
      ["英语作业", false],
    ],
  );
});

test("父子任务可分别编辑、完成和删除；元数据重开后保留", (t) => {
  const { store, filename, run } = setup(t);
  run(
    { action: "create", title: "项目", key: "@parent" },
    { action: "create", title: "草稿", parentId: "@parent", minutes: 90, priority: "特别重要" },
  );
  const [parent, child] = createJsonTaskStore(filename).list();
  assert.equal(child.parentId, parent.id);
  assert.equal(child.minutes, 90);
  assert.equal(child.priority, "特别重要");
  assert.match(run({ action: "list", parentId: parent.id }), /草稿/);
  assert.throws(() => run({ action: "update", id: parent.id, changes: { parentId: child.id } }));
  run({ action: "update", id: child.id, changes: { done: true, minutes: 60, priority: "重要" } });
  assert.equal(store.list()[0].done, false);
  store.remove(parent.id);
  const remaining = store.list();
  assert.equal(remaining.length, 1);
  assert.equal(remaining[0].id, child.id);
  assert.equal(remaining[0].parentId, undefined);
  assert.equal(remaining[0].done, true);
  assert.equal(remaining[0].minutes, 60);
  assert.equal(remaining[0].priority, "重要");
});

test("按日及严格早于日期或时间筛选，排除无截止任务", (t) => {
  const { store, run } = setup(t);
  for (const [title, due] of [
    ["甲", "2026-11-28"],
    ["乙", "2026-11-28T16:59"],
    ["丙", "2026-11-28T17:00"],
    ["丁", "2026-11-29"],
  ])
    run({ action: "create", title, due });
  store.create("戊");
  const on = run({ action: "list", on: "2026-11-28" });
  for (const name of ["甲", "乙", "丙"]) assert.ok(on.includes(name));
  assert.doesNotMatch(on, /丁|戊/);
  const before = run({ action: "list", before: "2026-11-28T17:00" });
  assert.match(before, /乙/);
  assert.doesNotMatch(before, /甲|丙|丁|戊/);
  assert.doesNotMatch(run({ action: "list", before: "2026-11-28" }), /甲|乙|丙|丁|戊/);
  assert.throws(() => run({ action: "create", title: "无效", due: "2026-02-30" }));
});

test("模型等待期间清单变化时要求重试", (t) => {
  const { store } = setup(t);
  const snapshot = store.list();
  store.create("其他请求");
  const plan = planSchema.parse({ actions: [{ action: "create", title: "旧请求" }] });
  assert.match(executePlan(plan, store, snapshot), /重新发送/);
  assert.equal(store.list().length, 1);
});
