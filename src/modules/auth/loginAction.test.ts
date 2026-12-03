import assert from "node:assert/strict";
import test from "node:test";

import { loginAction, type LoginActionState } from "./actions";
import { hashPassword } from "./password";
import type { AuthUser } from "./types";

const IDLE: LoginActionState = { status: "idle" };

function form(fields: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(fields)) data.set(key, value);
  return data;
}

function account(patch: Partial<AuthUser> & { passwordHash?: string } = {}) {
  return {
    id: 7,
    login: "olenka",
    displayName: "Оленка",
    role: "student" as const,
    email: "olenka@example.com",
    emailVerified: true,
    emailVerifyRequired: false,
    isBanned: false,
    passwordHash: hashPassword("correct-horse"),
    ...patch,
  };
}

test("loginAction asks for both fields when they are empty", async () => {
  const state = await loginAction(IDLE, form({ email: "", password: "" }));
  assert.deepEqual(state, { status: "error", code: "requiredFields" });
});

test("loginAction rejects a password that does not match and does not save a diagnostic", async () => {
  let attached = false;
  const state = await loginAction(
    IDLE,
    form({ email: "olenka@example.com", password: "wrong-password" }),
    {
      findUserByEmail: async () => account(),
      cancelDeletion: async () => undefined,
      attachGuestDiagnostic: async () => {
        attached = true;
        throw new Error("should not attach");
      },
    },
  );
  assert.deepEqual(state, { status: "error", code: "invalidCredentials" });
  assert.equal(attached, false);
});

test("loginAction rejects a banned account before opening a session", async () => {
  let opened = false;
  const state = await loginAction(
    IDLE,
    form({ email: "olenka@example.com", password: "correct-horse" }),
    {
      findUserByEmail: async () => account({ isBanned: true }),
      setSessionCookie: async () => {
        opened = true;
      },
      cancelDeletion: async () => undefined,
      recordLoginPresence: async () => undefined,
    },
  );
  assert.deepEqual(state, { status: "error", code: "accountBanned" });
  assert.equal(opened, false);
});

test("loginAction rejects a Telegram shadow profile even with a matching hash", async () => {
  let opened = false;
  const state = await loginAction(
    IDLE,
    form({ email: "olenka@example.com", password: "correct-horse" }),
    {
      findUserByEmail: async () => account({ passwordUnset: true }),
      setSessionCookie: async () => {
        opened = true;
      },
      cancelDeletion: async () => undefined,
      recordLoginPresence: async () => undefined,
    },
  );
  assert.deepEqual(state, { status: "error", code: "invalidCredentials" });
  assert.equal(opened, false);
});

test("loginAction keeps an unverified self-signup out", async () => {
  const state = await loginAction(
    IDLE,
    form({ email: "olenka@example.com", password: "correct-horse" }),
    {
      findUserByEmail: async () =>
        account({ emailVerified: false, emailVerifyRequired: true }),
      cancelDeletion: async () => undefined,
      recordLoginPresence: async () => undefined,
    },
  );
  assert.deepEqual(state, { status: "error", code: "emailUnverified" });
});

test("loginAction opens a session, saves a guest diagnostic, and redirects", async () => {
  let cookieUser = 0;
  let attached = 0;
  const state = await loginAction(
    IDLE,
    form({ email: "olenka@example.com", password: "correct-horse", next: "/topic" }),
    {
      findUserByEmail: async () => account(),
      recordLoginPresence: async () => undefined,
      cancelDeletion: async () => undefined,
      setSessionCookie: async (user) => {
        cookieUser = user.id;
      },
      attachGuestDiagnostic: async (userId) => {
        attached = userId;
        return {
          claimed: true,
          taskSessions: 1,
          taskMappings: 1,
          selfScores: 0,
          skippedSessions: 0,
          pendingGuestRows: 0,
        };
      },
      redirectTo: (path) => {
        throw new Error(`redirect:${path}`);
      },
    },
  ).catch((error: unknown) => error);
  assert.ok(state instanceof Error);
  assert.equal(state.message, "redirect:/topic");
  assert.equal(cookieUser, 7);
  assert.equal(attached, 7);
});

test("loginAction still signs in when the diagnostic save fails", async () => {
  await assert.rejects(
    () =>
      loginAction(
        IDLE,
        form({ email: "olenka@example.com", password: "correct-horse" }),
        {
          findUserByEmail: async () => account(),
          recordLoginPresence: async () => undefined,
          cancelDeletion: async () => undefined,
          setSessionCookie: async () => undefined,
          attachGuestDiagnostic: async () => {
            throw new Error("db down");
          },
          redirectTo: (path) => {
            throw new Error(`redirect:${path}`);
          },
        },
      ),
    { message: "redirect:/" },
  );
});

test("parent login opens its cabinet, and keeps an invite accept path", async () => {
  const cases = [
    [undefined, "/parent"],
    ["/topic", "/parent"],
    ["/assign", "/parent"],
    ["//example.com", "/parent"],
    ["/parent/accept?token=abc", "/parent/accept?token=abc"],
  ] as const;
  for (const [next, expected] of cases) {
    let openedRole: AuthUser["role"] | undefined;
    await assert.rejects(
      loginAction(
        IDLE,
        form({
          email: "olenka@example.com",
          password: "correct-horse",
          ...(next === undefined ? {} : { next }),
        }),
        {
          findUserByEmail: async () => account({ role: "parent" }),
          recordLoginPresence: async () => undefined,
          cancelDeletion: async () => undefined,
          setSessionCookie: async (user) => { openedRole = user.role; },
          attachGuestDiagnostic: async () => ({
            claimed: false,
            taskSessions: 0,
            taskMappings: 0,
            selfScores: 0,
            skippedSessions: 0,
            pendingGuestRows: 0,
          }),
          redirectTo: (path) => { throw new Error(`redirect:${path}`); },
        },
      ),
      { message: `redirect:${expected}` },
    );
    assert.equal(openedRole, "parent");
  }
});
