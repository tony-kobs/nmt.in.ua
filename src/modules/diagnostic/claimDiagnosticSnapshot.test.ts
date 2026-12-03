import assert from "node:assert/strict";
import test from "node:test";

import { SESSION_STATUS_COMPLETED, SESSION_STATUS_CREATED, SESSION_STATUS_PLANNED } from "@/modules/sessions/types";
import {
  isClaimableDiagnosticSnapshot,
  isDiagnosticGuestId,
  readSqlInt,
  type DiagnosticClaimSnapshot,
} from "./claimDiagnosticSnapshot";

const GUEST_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";

function snapshot(patch: Partial<DiagnosticClaimSnapshot> = {}): DiagnosticClaimSnapshot {
  return {
    id: 5,
    tasksNumber: 3,
    rightNumber: 2,
    sessionStatus: SESSION_STATUS_COMPLETED,
    mappingCount: 3,
    unanswered: 0,
    correct: 2,
    incorrect: 1,
    invalidStatus: 0,
    missingTask: 0,
    ...patch,
  };
}

test("isDiagnosticGuestId accepts only the UUID v4 the guest cookie mints", () => {
  assert.equal(isDiagnosticGuestId(GUEST_A), true);
  assert.equal(isDiagnosticGuestId("guest-a"), false);
  assert.equal(isDiagnosticGuestId(""), false);
  assert.equal(isDiagnosticGuestId(`${GUEST_A}' OR 1=1`), false);
});

test("a finished diagnostic with a matching score can be saved", () => {
  assert.equal(isClaimableDiagnosticSnapshot(snapshot()), true);
  assert.equal(
    isClaimableDiagnosticSnapshot(
      snapshot({
        tasksNumber: 10,
        rightNumber: 10,
        mappingCount: 10,
        correct: 10,
        incorrect: 0,
      }),
    ),
    true,
  );
});

test("an in-progress attempt is kept even while the stored score is still zero", () => {
  assert.equal(
    isClaimableDiagnosticSnapshot(
      snapshot({
        tasksNumber: 10,
        rightNumber: 0,
        sessionStatus: SESSION_STATUS_CREATED,
        mappingCount: 2,
        unanswered: 1,
        correct: 1,
        incorrect: 0,
      }),
    ),
    true,
  );
});

test("a finished score that does not match the answer rows is rejected", () => {
  assert.equal(
    isClaimableDiagnosticSnapshot(snapshot({ rightNumber: 3 })),
    false,
  );
  assert.equal(
    isClaimableDiagnosticSnapshot(snapshot({ tasksNumber: 10 })),
    false,
  );
  assert.equal(
    isClaimableDiagnosticSnapshot(snapshot({ unanswered: 1, incorrect: 0 })),
    false,
  );
});

test("unknown status, a missing task, or more than 10 rows is rejected", () => {
  assert.equal(isClaimableDiagnosticSnapshot(snapshot({ invalidStatus: 1, incorrect: 0 })), false);
  assert.equal(isClaimableDiagnosticSnapshot(snapshot({ missingTask: 1 })), false);
  assert.equal(isClaimableDiagnosticSnapshot(snapshot({ mappingCount: 11 })), false);
  assert.equal(
    isClaimableDiagnosticSnapshot(snapshot({ sessionStatus: SESSION_STATUS_PLANNED })),
    false,
  );
  assert.equal(isClaimableDiagnosticSnapshot(snapshot({ mappingCount: 0, correct: 0, incorrect: 0 })), false);
});

test("readSqlInt accepts MySQL integer strings and rejects fractions", () => {
  assert.equal(readSqlInt("10"), 10);
  assert.equal(readSqlInt("-1"), -1);
  assert.equal(readSqlInt(3), 3);
  assert.equal(readSqlInt("1.5"), null);
  assert.equal(readSqlInt("10abc"), null);
  assert.equal(readSqlInt(null), null);
});
