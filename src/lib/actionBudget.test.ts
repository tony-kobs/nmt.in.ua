import assert from "node:assert/strict";
import test from "node:test";

import { LIMIT_ACTION_ACTOR, LIMIT_ACTION_CONTENT_STAFF } from "./requestBudget";
import { takeContentActionBudget } from "./actionBudget";
import { formatRateLimitLog, type RateLimitLogEvent } from "./rateLimit";

test("content staff get 600 and a student stays at 180", () => {
  const buckets = new Map();
  const now = 5_000;
  for (let i = 0; i < LIMIT_ACTION_CONTENT_STAFF; i += 1) {
    const verdict = takeContentActionBudget({
      userId: 3,
      role: "admin",
      action: "deleteQuizTask",
      path: "/",
      now,
      buckets,
    });
    assert.equal(verdict.ok, true);
  }
  const logs: RateLimitLogEvent[] = [];
  const blocked = takeContentActionBudget(
    {
      userId: 3,
      role: "dev",
      action: "publishQuizTasks",
      path: "/",
      now,
      buckets,
    },
    (event) => {
      logs.push(event);
    },
  );
  assert.deepEqual(blocked, { ok: false, retryAfterSec: 60 });
  assert.equal(logs.length, 1);
  assert.equal(logs[0]?.keyType, "user");
  assert.equal(logs[0]?.userId, 3);
  assert.equal(logs[0]?.role, "dev");
  assert.equal(logs[0]?.action, "publishQuizTasks");
  assert.equal(logs[0]?.count, LIMIT_ACTION_CONTENT_STAFF);
  assert.equal(logs[0]?.limit, LIMIT_ACTION_CONTENT_STAFF);
  const line = formatRateLimitLog(logs[0]!);
  assert.equal(line.includes("203.0.113"), false);
  assert.equal(line.includes("content:user"), false);

  const teacher = takeContentActionBudget({
    userId: 8,
    role: "teacher",
    action: "deleteTask",
    path: "/admin/marathons/4",
    now,
    buckets,
  });
  assert.equal(teacher.ok, true);

  for (let i = 0; i < LIMIT_ACTION_ACTOR; i += 1) {
    assert.equal(
      takeContentActionBudget({
        userId: 1,
        role: "student",
        action: "deleteQuizTask",
        path: "/",
        now,
        buckets,
      }).ok,
      true,
    );
  }
  const student = takeContentActionBudget({
    userId: 1,
    role: "student",
    action: "deleteQuizTask",
    path: "/",
    now,
    buckets,
  });
  assert.equal(student.ok, false);
});
