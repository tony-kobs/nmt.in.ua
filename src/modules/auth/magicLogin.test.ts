import assert from "node:assert/strict";
import test from "node:test";

import { AUTH_TOKEN_TTL_MS, consumeAuthToken, hashAuthToken, issueAuthToken } from "./authTokens";
import type { SqlConnection } from "@/lib/db/mysql";
import { magicLoginPath, openMagicLogin } from "./magicLogin";
import type { AuthUser } from "./types";

test("magic login path keeps the token and an internal next path", () => {
  const path = magicLoginPath("raw-token", "/marathon/vesna/map");
  assert.match(path, /^\/login\/magic\?/);
  const params = new URLSearchParams(path.split("?")[1]);
  assert.equal(params.get("token"), "raw-token");
  assert.equal(params.get("next"), "/marathon/vesna/map");
  assert.equal(new URLSearchParams(magicLoginPath("raw", "https://evil.example").split("?")[1]).get("next"), "/");
});

test("magic_login tokens last 20 minutes and work once", async () => {
  const tokens: { hash: string; purpose: string; used: boolean; expires: Date; userId: number }[] = [];
  const connection: SqlConnection = {
    beginTransaction: async () => {},
    commit: async () => {},
    rollback: async () => {},
    release: () => {},
    query: async <T,>(sql: string, params: unknown[] = []) => {
      if (sql.includes("schema_migrations")) return (params as string[]).map((version) => ({ version })) as T[];
      if (sql.includes("FROM auth_tokens") && sql.includes("token_hash")) {
        const [hash, purpose] = params;
        const row = tokens.find((token) => token.hash === hash && token.purpose === purpose);
        return (row ? [{
          id: 1,
          user_id: row.userId,
          expires_at: row.expires,
          used_at: row.used ? new Date() : null,
        }] : []) as T[];
      }
      return [] as T[];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      if (sql.includes("INSERT INTO auth_tokens")) {
        tokens.push({
          userId: Number(params[0]),
          purpose: String(params[1]),
          hash: String(params[2]),
          expires: params[3] instanceof Date ? params[3] : new Date(String(params[3])),
          used: false,
        });
      }
      if (sql.includes("UPDATE auth_tokens SET used_at")) {
        const row = tokens[0];
        if (row) row.used = true;
      }
      if (sql.includes("used_at IS NULL")) {
        for (const row of tokens) {
          if (row.userId === Number(params[0]) && row.purpose === params[1]) row.used = true;
        }
      }
      return { insertId: 1, affectedRows: 1 };
    },
  };
  const deps = { getConnection: async () => connection };
  assert.equal(AUTH_TOKEN_TTL_MS.magic_login, 20 * 60 * 1000);
  const before = Date.now();
  const issued = await issueAuthToken(4, "magic_login", deps);
  assert.equal(tokens[0]?.hash, hashAuthToken(issued.rawToken));
  assert.notEqual(tokens[0]?.hash, issued.rawToken);
  assert.ok(issued.expiresAt.getTime() >= before + AUTH_TOKEN_TTL_MS.magic_login - 1000);
  assert.ok(issued.expiresAt.getTime() <= Date.now() + AUTH_TOKEN_TTL_MS.magic_login + 1000);

  const first = await consumeAuthToken(issued.rawToken, "magic_login", deps);
  assert.deepEqual(first, { ok: true, userId: 4 });
  const second = await consumeAuthToken(issued.rawToken, "magic_login", deps);
  assert.equal(second.ok, false);
  if (!second.ok) assert.equal(second.code, "used");
});

test("openMagicLogin returns the account once and rejects a banned one", async () => {
  const user: AuthUser = { id: 4, login: "tg100", displayName: "Олена", role: "student" };
  let used = false;
  const opened = await openMagicLogin("raw", {
    consume: async () => {
      if (used) return { ok: false, code: "used", userId: 4 };
      used = true;
      return { ok: true, userId: 4 };
    },
    findUser: async () => user,
  });
  assert.equal(opened.ok, true);
  const again = await openMagicLogin("raw", {
    consume: async () => ({ ok: false, code: "used", userId: 4 }),
    findUser: async () => user,
  });
  assert.deepEqual(again, { ok: false, code: "used" });

  const banned = await openMagicLogin("raw", {
    consume: async () => ({ ok: true, userId: 4 }),
    findUser: async () => ({ ...user, isBanned: true }),
  });
  assert.deepEqual(banned, { ok: false, code: "banned" });
});
