import assert from "node:assert/strict";
import test from "node:test";

import {
  attachGuestDiagnostic,
  rememberGuestDiagnostic,
} from "./attachGuestDiagnostic";
import { EMPTY_CLAIM, type ClaimGuestProgressResult } from "./claimGuestProgress";

function claimed(patch: Partial<ClaimGuestProgressResult> = {}): ClaimGuestProgressResult {
  return {
    claimed: true,
    taskSessions: 1,
    taskMappings: 2,
    selfScores: 0,
    skippedSessions: 0,
    pendingGuestRows: 0,
    ...patch,
  };
}

test("clears the guest cookie only after every row was saved", async () => {
  let cleared = 0;
  const result = await attachGuestDiagnostic(7, {
    claimGuestProgress: async (userId) => {
      assert.equal(userId, 7);
      return claimed();
    },
    clearGuestCookie: async () => {
      cleared += 1;
    },
  });
  assert.equal(result.claimed, true);
  assert.equal(cleared, 1);
});

test("leaves the cookie when the guest never took the diagnostic", async () => {
  let cleared = 0;
  const result = await attachGuestDiagnostic(7, {
    claimGuestProgress: async () => EMPTY_CLAIM,
    clearGuestCookie: async () => {
      cleared += 1;
    },
  });
  assert.equal(result.claimed, false);
  assert.equal(cleared, 0);
});

test("leaves the cookie when a row failed validation and is still on the guest", async () => {
  let cleared = 0;
  await attachGuestDiagnostic(7, {
    claimGuestProgress: async () => claimed({ pendingGuestRows: 1, skippedSessions: 1 }),
    clearGuestCookie: async () => {
      cleared += 1;
    },
  });
  assert.equal(cleared, 0);
});

test("does not clear the cookie when the claim itself fails", async () => {
  let cleared = 0;
  await assert.rejects(() =>
    attachGuestDiagnostic(7, {
      claimGuestProgress: async () => {
        throw new Error("db down");
      },
      clearGuestCookie: async () => {
        cleared += 1;
      },
    }),
  );
  assert.equal(cleared, 0);
});

test("rememberGuestDiagnostic swallows a database error so sign-in can continue", async () => {
  let called = 0;
  await rememberGuestDiagnostic(4, async () => {
    called += 1;
    throw new Error("db down");
  });
  assert.equal(called, 1);
});

test("a second attach after the cookie was cleared is a no-op", async () => {
  let calls = 0;
  let cleared = 0;
  const attach = () =>
    attachGuestDiagnostic(7, {
      claimGuestProgress: async () => {
        calls += 1;
        return calls === 1 ? claimed() : EMPTY_CLAIM;
      },
      clearGuestCookie: async () => {
        cleared += 1;
      },
    });
  await attach();
  const replay = await attach();
  assert.equal(replay.claimed, false);
  assert.equal(cleared, 1);
});
