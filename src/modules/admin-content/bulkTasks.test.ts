import assert from "node:assert/strict";
import test from "node:test";

import type { SqlConnection } from "@/lib/db/mysql";
import { AdminContentError } from "./types";
import { publishQuizTasks, updateQuizTasksDifficulty } from "./store";

function fakeConnection(existing: number[]) {
  const events: string[] = [];
  const statements: string[] = [];
  const connection = {
    async beginTransaction() {
      events.push("begin");
    },
    async commit() {
      events.push("commit");
    },
    async rollback() {
      events.push("rollback");
    },
    release() {
      events.push("release");
    },
    async execute(sql: string) {
      events.push("execute");
      statements.push(sql);
      return { insertId: 0, affectedRows: existing.length };
    },
    async query<T>(sql: string): Promise<T[]> {
      events.push("query");
      statements.push(sql);
      return existing.map((id) => ({ id })) as T[];
    },
  } satisfies SqlConnection;
  return { connection, events, statements };
}

test("updateQuizTasksDifficulty writes every id in one transaction", async () => {
  const db = fakeConnection([10, 11]);
  const count = await updateQuizTasksDifficulty([10, 11], 4, {
    getConnection: async () => db.connection,
  });
  assert.equal(count, 2);
  assert.deepEqual(db.events, ["begin", "execute", "query", "commit", "release"]);
  assert.match(db.statements[0] ?? "", /UPDATE quiz_tasks SET difficulty = \? WHERE id IN \(\?, \?\)/);
  assert.equal(db.events.filter((event) => event === "begin").length, 1);
});

test("publishQuizTasks publishes the set in one transaction and skips a missing id", async () => {
  const db = fakeConnection([10]);
  const count = await publishQuizTasks([10, 11], {
    getConnection: async () => db.connection,
  });
  assert.equal(count, 1);
  assert.match(db.statements[0] ?? "", /SET status = 'published'/);
  assert.equal(db.events.filter((event) => event === "commit").length, 1);
});

test("a bulk write with no remaining rows rolls back", async () => {
  const db = fakeConnection([]);
  await assert.rejects(
    () =>
      publishQuizTasks([4], {
        getConnection: async () => db.connection,
      }),
    (error: unknown) => error instanceof AdminContentError && error.code === "not_found",
  );
  assert.equal(db.events.includes("rollback"), true);
  assert.equal(db.events.includes("commit"), false);
});

test("an invalid difficulty does not open a transaction", async () => {
  let opened = false;
  await assert.rejects(
    () =>
      updateQuizTasksDifficulty([1], 0, {
        getConnection: async () => {
          opened = true;
          throw new Error("should not connect");
        },
      }),
    (error: unknown) => error instanceof AdminContentError && error.code === "invalid_input",
  );
  assert.equal(opened, false);
});
