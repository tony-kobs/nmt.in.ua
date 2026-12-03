import assert from "node:assert/strict";
import test from "node:test";

import { verifyEmailAction } from "./actions";
import type { AuthUser } from "./types";

const student: AuthUser = {
  id: 15,
  login: "maria",
  displayName: "Марія",
  role: "student",
  email: "maria@example.com",
  emailVerified: true,
  isBanned: false,
};

const quietClaim = {
  claimed: true,
  taskSessions: 1,
  taskMappings: 2,
  selfScores: 0,
  skippedSessions: 0,
  pendingGuestRows: 0,
};

test("verifyEmailAction signs in and saves the guest diagnostic", async () => {
  const events: string[] = [];
  const result = await verifyEmailAction("token", {
    consumeAuthToken: async () => ({ ok: true, userId: 15 }),
    markEmailVerified: async (userId) => {
      events.push(`verified:${userId}`);
    },
    findUserById: async () => student,
    recordLoginPresence: async (userId) => {
      events.push(`presence:${userId}`);
    },
    setSessionCookie: async (user) => {
      events.push(`session:${user.id}`);
    },
    attachGuestDiagnostic: async (userId) => {
      events.push(`attach:${userId}`);
      return quietClaim;
    },
  });
  assert.deepEqual(result, { status: "ok" });
  assert.deepEqual(events, ["verified:15", "presence:15", "session:15", "attach:15"]);
});

test("a reused confirmation link still saves the diagnostic once the account is verified", async () => {
  let attached = 0;
  const result = await verifyEmailAction("token", {
    consumeAuthToken: async () => ({ ok: false, code: "used", userId: 15 }),
    findUserById: async () => student,
    recordLoginPresence: async () => undefined,
    setSessionCookie: async () => undefined,
    attachGuestDiagnostic: async (userId) => {
      attached = userId;
      return quietClaim;
    },
  });
  assert.deepEqual(result, { status: "ok" });
  assert.equal(attached, 15);
});

test("an invalid confirmation link does not save a diagnostic", async () => {
  let attached = false;
  const result = await verifyEmailAction("token", {
    consumeAuthToken: async () => ({ ok: false, code: "invalid" }),
    attachGuestDiagnostic: async () => {
      attached = true;
      return quietClaim;
    },
  });
  assert.deepEqual(result, { status: "error", code: "invalid" });
  assert.equal(attached, false);
});

test("a banned account keeps the diagnostic without a session", async () => {
  let opened = false;
  let attached = 0;
  const result = await verifyEmailAction("token", {
    consumeAuthToken: async () => ({ ok: true, userId: 15 }),
    markEmailVerified: async () => undefined,
    findUserById: async () => ({ ...student, isBanned: true }),
    setSessionCookie: async () => {
      opened = true;
    },
    attachGuestDiagnostic: async (userId) => {
      attached = userId;
      return quietClaim;
    },
  });
  assert.deepEqual(result, { status: "ok" });
  assert.equal(opened, false);
  assert.equal(attached, 15);
});
