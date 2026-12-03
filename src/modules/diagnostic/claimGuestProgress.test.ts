import assert from "node:assert/strict";
import test from "node:test";

import type { SqlConnection } from "@/lib/db/mysql";
import { claimGuestProgress } from "./claimGuestProgress";

const GUEST_A = "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
const GUEST_B = "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb";

type SessionRow = {
  id: number;
  user_id: number | null;
  guest_token: string | null;
  session_type: number;
  tasks_number: number | string;
  right_number: number | string;
  session_status: number | string;
  expire_time?: number;
};

type MappingRow = {
  session_id: number;
  user_id: number | null;
  guest_token: string | null;
  status: number | string;
  task_id: number | null;
};

type ScoreRow = {
  user_id: number | null;
  guest_token: string | null;
  score: number;
  source: string;
  theme_id: number | null;
};

function finishedSession(patch: Partial<SessionRow> = {}): SessionRow {
  return {
    id: 1,
    user_id: null,
    guest_token: GUEST_A,
    session_type: 5,
    tasks_number: 2,
    right_number: 1,
    session_status: 1,
    expire_time: 1_700_086_400,
    ...patch,
  };
}

function answers(sessionId: number, guest = GUEST_A): MappingRow[] {
  return [
    { session_id: sessionId, user_id: null, guest_token: guest, status: 1, task_id: 10 },
    { session_id: sessionId, user_id: null, guest_token: guest, status: -1, task_id: 11 },
  ];
}

function makeDb(rows: {
  sessions: SessionRow[];
  mappings: MappingRow[];
  scores: ScoreRow[];
}) {
  const statements: string[] = [];
  let rolledBack = false;
  let committed = false;
  let released = false;
  let failOn = "";
  let updates = 0;

  const connection: SqlConnection = {
    beginTransaction: async () => {},
    query: async <T>(sql: string, params: unknown[] = []): Promise<T[]> => {
      statements.push(sql);
      if (sql.includes("COUNT(*)")) {
        const token = String(params[0]);
        return [
          {
            sessions: rows.sessions.filter((row) => row.guest_token === token && row.user_id === null).length,
            mappings: rows.mappings.filter((row) => row.guest_token === token && row.user_id === null).length,
          },
        ] as T[];
      }
      if (sql.includes("FROM task_sessions")) {
        const token = String(params[0]);
        return rows.sessions
          .filter(
            (row) =>
              row.guest_token === token &&
              row.user_id === null &&
              row.session_type === 5,
          )
          .map((row) => ({
            id: row.id,
            tasksNumber: row.tasks_number,
            rightNumber: row.right_number,
            sessionStatus: row.session_status,
          })) as T[];
      }
      if (sql.includes("FROM tasks2session")) {
        const token = String(params[0]);
        const ids = new Set((params.slice(1) as number[]).map(Number));
        return rows.mappings
          .filter(
            (row) =>
              row.guest_token === token &&
              row.user_id === null &&
              ids.has(row.session_id),
          )
          .map((row) => ({
            sessionId: row.session_id,
            status: row.status,
            taskId: row.task_id,
          })) as T[];
      }
      if (sql.includes("FROM quiz_tasks")) {
        const ids = new Set((params as number[]).map(Number));
        const known = new Set(
          rows.mappings
            .map((row) => row.task_id)
            .filter((id): id is number => id !== null && id > 0),
        );
        return [...ids].filter((id) => known.has(id)).map((id) => ({ id })) as T[];
      }
      return [];
    },
    execute: async (sql: string, params: unknown[] = []) => {
      statements.push(sql);
      updates += 1;
      if (failOn && sql.includes(failOn) && updates > 0) {
        throw new Error("simulated DB failure mid-claim");
      }
      const userId = Number(params[0]);
      const token = String(params[1]);
      if (sql.includes("UPDATE task_sessions")) {
        const ids = new Set((params.slice(2) as number[]).map(Number));
        let affected = 0;
        for (const row of rows.sessions) {
          if (
            row.guest_token === token &&
            row.user_id === null &&
            row.session_type === 5 &&
            ids.has(row.id)
          ) {
            row.user_id = userId;
            row.guest_token = null;
            affected += 1;
          }
        }
        return { insertId: 0, affectedRows: affected };
      }
      if (sql.includes("UPDATE tasks2session")) {
        const ids = new Set((params.slice(2) as number[]).map(Number));
        let affected = 0;
        for (const row of rows.mappings) {
          if (row.guest_token === token && row.user_id === null && ids.has(row.session_id)) {
            row.user_id = userId;
            row.guest_token = null;
            affected += 1;
          }
        }
        return { insertId: 0, affectedRows: affected };
      }
      if (sql.includes("UPDATE user_self_scores")) {
        let affected = 0;
        for (const row of rows.scores) {
          const overall = row.source === "diagnostic_overall" && row.theme_id === null;
          const topic = row.source === "pre_topic" && row.theme_id !== null && row.theme_id > 0;
          if (
            row.guest_token === token &&
            row.user_id === null &&
            row.score >= 1 &&
            row.score <= 10 &&
            (overall || topic)
          ) {
            row.user_id = userId;
            row.guest_token = null;
            affected += 1;
          }
        }
        return { insertId: 0, affectedRows: affected };
      }
      return { insertId: 0, affectedRows: 0 };
    },
    commit: async () => {
      committed = true;
    },
    rollback: async () => {
      rolledBack = true;
    },
    release: () => {
      released = true;
    },
  };

  return {
    connection,
    rows,
    statements,
    failWhenSqlIncludes(fragment: string) {
      failOn = fragment;
    },
    isCommitted: () => committed,
    isRolledBack: () => rolledBack,
    isReleased: () => released,
  };
}

function claim(rows: Parameters<typeof makeDb>[0], token: string | null, userId = 42) {
  const db = makeDb(rows);
  const result = claimGuestProgress(userId, {
    getConnection: async () => db.connection,
    getGuestToken: async () => token,
  });
  return { db, result };
}

test("does nothing when there is no guest cookie", async () => {
  let opened = false;
  const result = await claimGuestProgress(99, {
    getConnection: async () => {
      opened = true;
      throw new Error("no connection");
    },
    getGuestToken: async () => null,
  });
  assert.equal(result.claimed, false);
  assert.equal(opened, false);
});

test("rejects a guest id that was not minted as a UUID", async () => {
  let opened = false;
  const result = await claimGuestProgress(42, {
    getConnection: async () => {
      opened = true;
      throw new Error("no connection");
    },
    getGuestToken: async () => "guest-a",
  });
  assert.equal(result.claimed, false);
  assert.equal(opened, false);
});

test("rejects a non-positive account id before reading the cookie", async () => {
  let read = false;
  const result = await claimGuestProgress(0, {
    getConnection: async () => {
      throw new Error("no connection");
    },
    getGuestToken: async () => {
      read = true;
      return GUEST_A;
    },
  });
  assert.equal(result.claimed, false);
  assert.equal(read, false);
});

test("transfers a finished diagnostic, its answers and a valid self-score", async () => {
  const { db, result } = claim(
    {
      sessions: [finishedSession()],
      mappings: answers(1),
      scores: [
        { user_id: null, guest_token: GUEST_A, score: 7, source: "diagnostic_overall", theme_id: null },
        { user_id: null, guest_token: GUEST_A, score: 11, source: "diagnostic_overall", theme_id: null },
        { user_id: null, guest_token: GUEST_A, score: 4, source: "diagnostic_overall", theme_id: 3 },
      ],
    },
    GUEST_A,
  );
  const saved = await result;
  assert.equal(saved.claimed, true);
  assert.equal(saved.taskSessions, 1);
  assert.equal(saved.taskMappings, 2);
  assert.equal(saved.selfScores, 1);
  assert.equal(saved.skippedSessions, 0);
  assert.equal(saved.pendingGuestRows, 0);
  assert.equal(db.rows.sessions[0]!.user_id, 42);
  assert.equal(db.rows.sessions[0]!.guest_token, null);
  assert.equal(db.rows.sessions[0]!.expire_time, 1_700_086_400);
  assert.ok(db.rows.mappings.every((row) => row.user_id === 42 && row.guest_token === null));
  assert.equal(db.rows.scores[0]!.user_id, 42);
  assert.equal(db.rows.scores[1]!.guest_token, GUEST_A);
  assert.equal(db.rows.scores[2]!.guest_token, GUEST_A);
  assert.ok(db.isCommitted());
  const sessionUpdate = db.statements.find((sql) => sql.includes("UPDATE task_sessions"));
  assert.ok(sessionUpdate);
  assert.match(sessionUpdate!, /session_type = 5/);
  assert.doesNotMatch(sessionUpdate!, /expire_time/);
});

test("keeps an older diagnostic already stored on the account", async () => {
  const { db, result } = claim(
    {
      sessions: [
        finishedSession({ id: 8, user_id: 42, guest_token: null }),
        finishedSession({ id: 9 }),
      ],
      mappings: answers(9),
      scores: [],
    },
    GUEST_A,
  );
  const saved = await result;
  assert.equal(saved.taskSessions, 1);
  assert.equal(db.rows.sessions[0]!.id, 8);
  assert.equal(db.rows.sessions[0]!.user_id, 42);
  assert.equal(db.rows.sessions[1]!.user_id, 42);
  assert.equal(db.rows.sessions[1]!.id, 9);
});

test("leaves a tampered finished score on the guest and still saves a valid one", async () => {
  const { db, result } = claim(
    {
      sessions: [
        finishedSession({ id: 1, right_number: 9 }),
        finishedSession({ id: 2 }),
      ],
      mappings: [...answers(1), ...answers(2)],
      scores: [],
    },
    GUEST_A,
  );
  const saved = await result;
  assert.equal(saved.skippedSessions, 1);
  assert.equal(saved.taskSessions, 1);
  assert.ok(saved.pendingGuestRows > 0);
  const skipped = db.rows.sessions.find((row) => row.id === 1);
  const kept = db.rows.sessions.find((row) => row.id === 2);
  assert.equal(skipped!.guest_token, GUEST_A);
  assert.equal(skipped!.user_id, null);
  assert.equal(kept!.user_id, 42);
  assert.equal(kept!.guest_token, null);
});

test("replaying the same claim does not move the row again", async () => {
  const rows = {
    sessions: [finishedSession()],
    mappings: answers(1),
    scores: [],
  };
  const db = makeDb(rows);
  const deps = {
    getConnection: async () => db.connection,
    getGuestToken: async () => GUEST_A,
  };
  await claimGuestProgress(42, deps);
  const replay = await claimGuestProgress(42, deps);
  assert.equal(replay.claimed, false);
  assert.equal(replay.taskSessions, 0);
  assert.equal(rows.sessions[0]!.user_id, 42);
});

test("does not touch another guest", async () => {
  const { db, result } = claim(
    {
      sessions: [finishedSession(), finishedSession({ id: 2, guest_token: GUEST_B })],
      mappings: [...answers(1), ...answers(2, GUEST_B)],
      scores: [],
    },
    GUEST_A,
  );
  await result;
  const other = db.rows.sessions.find((row) => row.id === 2);
  assert.equal(other!.guest_token, GUEST_B);
  assert.equal(other!.user_id, null);
  assert.ok(db.rows.mappings.some((row) => row.guest_token === GUEST_B));
});

test("a topic session that somehow carries the guest token is not a diagnostic", async () => {
  const { db, result } = claim(
    {
      sessions: [finishedSession({ session_type: 1 })],
      mappings: answers(1),
      scores: [],
    },
    GUEST_A,
  );
  const saved = await result;
  assert.equal(saved.claimed, false);
  assert.equal(db.rows.sessions[0]!.guest_token, GUEST_A);
  assert.equal(db.rows.mappings[0]!.guest_token, GUEST_A);
});

test("reads numeric strings the way MySQL returns them", async () => {
  const { result } = claim(
    {
      sessions: [
        finishedSession({
          tasks_number: "2",
          right_number: "1",
          session_status: "1",
        }),
      ],
      mappings: answers(1).map((row) => ({ ...row, status: String(row.status) })),
      scores: [],
    },
    GUEST_A,
  );
  const saved = await result;
  assert.equal(saved.claimed, true);
  assert.equal(saved.pendingGuestRows, 0);
});

test("rolls back when a later update fails", async () => {
  const db = makeDb({
    sessions: [finishedSession()],
    mappings: answers(1),
    scores: [{ user_id: null, guest_token: GUEST_A, score: 3, source: "pre_topic", theme_id: 4 }],
  });
  db.failWhenSqlIncludes("UPDATE user_self_scores");
  await assert.rejects(() =>
    claimGuestProgress(42, {
      getConnection: async () => db.connection,
      getGuestToken: async () => GUEST_A,
    }),
  );
  assert.ok(db.isRolledBack());
  assert.equal(db.isCommitted(), false);
  assert.ok(db.isReleased());
});
