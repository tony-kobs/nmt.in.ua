import assert from "node:assert/strict";
import test from "node:test";

import type { SqlConnection } from "@/lib/db/mysql";
import { claimWebAccount } from "./claimWebAccount";
import { verifyPassword } from "./password";

type Row = {
  id: number;
  email: string | null;
  password_hash: string;
  password_unset: number;
  is_banned: number;
  display_name: string;
};

function memory(rows: Row[]) {
  const snapshot = () => JSON.stringify(rows);
  let saved = snapshot();
  const connection: SqlConnection = {
    beginTransaction: async () => {
      saved = snapshot();
    },
    commit: async () => {
      saved = snapshot();
    },
    rollback: async () => {
      const parsed = JSON.parse(saved) as Row[];
      rows.splice(0, rows.length, ...parsed);
    },
    release: () => {},
    query: async <T,>(sql: string, params: unknown[] = []) => {
      if (sql.includes("schema_migrations")) {
        return (params as string[]).map((version) => ({ version })) as T[];
      }
      if (sql.includes("WHERE id = ?") && sql.includes("FOR UPDATE")) {
        return rows.filter((row) => row.id === Number(params[0])) as T[];
      }
      if (sql.includes("WHERE email = ?")) {
        const email = String(params[0]);
        const except = Number(params[1]);
        return rows.filter((row) => row.email === email && row.id !== except) as T[];
      }
      return [] as T[];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("UPDATE app_users")) {
        const [email, passwordHash, userId] = params;
        const row = rows.find((item) => item.id === Number(userId) && item.email == null && item.password_unset === 1);
        if (!row) return { insertId: 0, affectedRows: 0 };
        row.email = String(email);
        row.password_hash = String(passwordHash);
        row.password_unset = 0;
        return { insertId: 0, affectedRows: 1 };
      }
      return { insertId: 0, affectedRows: 0 };
    },
  };
  return {
    rows,
    deps: {
      getConnection: async () => connection,
      sendVerificationMail: async () => ({ ok: true }),
    },
  };
}

test("claimWebAccount sets email and a real password on a shadow profile", async () => {
  const db = memory([{
    id: 4,
    email: null,
    password_hash: "scrypt:old",
    password_unset: 1,
    is_banned: 0,
    display_name: "Олена",
  }]);
  const result = await claimWebAccount({
    userId: 4,
    email: "Olena@Example.com",
    password: "correct-horse",
    passwordConfirm: "correct-horse",
  }, db.deps);
  assert.deepEqual(result, { ok: true, email: "olena@example.com" });
  assert.equal(db.rows[0]?.email, "olena@example.com");
  assert.equal(db.rows[0]?.password_unset, 0);
  assert.equal(verifyPassword("correct-horse", db.rows[0]!.password_hash), true);
  assert.equal(verifyPassword("correct-horse", "scrypt:old"), false);
});

test("claimWebAccount leaves the shadow profile when the email is taken", async () => {
  const db = memory([
    { id: 4, email: null, password_hash: "scrypt:old", password_unset: 1, is_banned: 0, display_name: "Олена" },
    { id: 9, email: "olena@example.com", password_hash: "scrypt:web", password_unset: 0, is_banned: 0, display_name: "Інша" },
  ]);
  const result = await claimWebAccount({
    userId: 4,
    email: "olena@example.com",
    password: "correct-horse",
    passwordConfirm: "correct-horse",
  }, db.deps);
  assert.deepEqual(result, { ok: false, code: "emailTaken" });
  assert.equal(db.rows[0]?.email, null);
  assert.equal(db.rows[0]?.password_unset, 1);
  assert.equal(db.rows[0]?.password_hash, "scrypt:old");
});

test("claimWebAccount refuses a profile that already has a password", async () => {
  const db = memory([{
    id: 4,
    email: null,
    password_hash: "scrypt:real",
    password_unset: 0,
    is_banned: 0,
    display_name: "Олена",
  }]);
  const result = await claimWebAccount({
    userId: 4,
    email: "olena@example.com",
    password: "correct-horse",
    passwordConfirm: "nope",
  }, db.deps);
  assert.deepEqual(result, { ok: false, code: "passwordMismatch" });
  const taken = await claimWebAccount({
    userId: 4,
    email: "olena@example.com",
    password: "correct-horse",
    passwordConfirm: "correct-horse",
  }, db.deps);
  assert.deepEqual(taken, { ok: false, code: "alreadyWeb" });
  assert.equal(db.rows[0]?.password_hash, "scrypt:real");
});
