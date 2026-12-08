import "server-only";

import type { SqlConnection } from "@/lib/db/mysql";
import { getGuestId } from "@/modules/auth/guestToken";
import {
  TASK_STATUS_CORRECT,
  TASK_STATUS_INCORRECT,
  TASK_STATUS_UNANSWERED,
} from "@/modules/testing/types";
import {
  isClaimableDiagnosticSnapshot,
  isDiagnosticGuestId,
  readSqlInt,
  type DiagnosticClaimSnapshot,
} from "./claimDiagnosticSnapshot";

const SESSION_TYPE_DIAGNOSTIC = 5;

// Ownership columns only. `expire_time`, `start_time`, `time` and
// `session_status` stay as the guest attempt wrote them. A claim moves the
// row onto an account; it does not start a new 24h window or rewrite the score.
const SQL_LIST_SESSIONS = `
  SELECT id, tasks_number AS tasksNumber, right_number AS rightNumber, session_status AS sessionStatus
  FROM task_sessions
  WHERE user_id IS NULL AND guest_token = ? AND session_type = ${SESSION_TYPE_DIAGNOSTIC}
  FOR UPDATE
`;

const SQL_LIST_MAPPINGS = `
  SELECT session_id AS sessionId, status, task_id AS taskId
  FROM tasks2session
  WHERE user_id IS NULL AND guest_token = ? AND session_id IN (__IDS__)
  FOR UPDATE
`;

const SQL_EXISTING_TASKS = `
  SELECT id
  FROM quiz_tasks
  WHERE id IN (__IDS__)
`;

const SQL_CLAIM_SESSIONS = `
  UPDATE task_sessions
  SET user_id = ?, guest_token = NULL
  WHERE user_id IS NULL AND guest_token = ? AND session_type = ${SESSION_TYPE_DIAGNOSTIC}
    AND id IN (__IDS__)
`;

const SQL_CLAIM_MAPPINGS = `
  UPDATE tasks2session
  SET user_id = ?, guest_token = NULL
  WHERE user_id IS NULL AND guest_token = ? AND session_id IN (__IDS__)
`;

const SQL_CLAIM_SELF_SCORES = `
  UPDATE user_self_scores
  SET user_id = ?, guest_token = NULL
  WHERE guest_token = ? AND user_id IS NULL
    AND score BETWEEN 1 AND 10
    AND (
      (source = 'diagnostic_overall' AND theme_id IS NULL)
      OR (source = 'pre_topic' AND theme_id IS NOT NULL AND theme_id > 0)
    )
`;

const SQL_LEFTOVER = `
  SELECT
    (SELECT COUNT(*) FROM task_sessions WHERE guest_token = ? AND user_id IS NULL) AS sessions,
    (SELECT COUNT(*) FROM tasks2session WHERE guest_token = ? AND user_id IS NULL) AS mappings
`;

export type ClaimGuestProgressResult = {
  claimed: boolean;
  taskSessions: number;
  taskMappings: number;
  selfScores: number;
  /** Diagnostic sessions that failed the shape check and stayed on the guest. */
  skippedSessions: number;
  /** Guest-owned rows still present after this attempt. Cookie stays if this is not 0. */
  pendingGuestRows: number;
};

export const EMPTY_CLAIM: ClaimGuestProgressResult = {
  claimed: false,
  taskSessions: 0,
  taskMappings: 0,
  selfScores: 0,
  skippedSessions: 0,
  pendingGuestRows: 0,
};

type ClaimGuestProgressDeps = {
  getConnection: () => Promise<SqlConnection>;
  getGuestToken: () => Promise<string | null>;
};

type SessionListRow = {
  id: unknown;
  tasksNumber: unknown;
  rightNumber: unknown;
  sessionStatus: unknown;
};

type MappingListRow = {
  sessionId: unknown;
  status: unknown;
  taskId: unknown;
};

type LeftoverRow = {
  sessions: unknown;
  mappings: unknown;
};

async function loadDefaultConnection(): Promise<SqlConnection> {
  const { getConnection } = await import("@/lib/db/mysql");
  return getConnection();
}

function placeholders(ids: readonly number[]): string {
  return ids.map(() => "?").join(", ");
}

function withIds(sql: string, ids: readonly number[]): string {
  return sql.replace("__IDS__", placeholders(ids));
}

function countOrBlock(value: unknown): number | null {
  const parsed = readSqlInt(value);
  if (parsed === null || parsed < 0) return null;
  return parsed;
}

/**
 * Moves this browser's guest diagnostic onto `newUserId`.
 *
 * The guest id comes from the signed `nmt_guest` cookie, never from the
 * form. Only `session_type = 5` rows whose answers match a real diagnostic
 * attempt are transferred. An account that already has older diagnostics
 * keeps them: this is an insert of ownership, not a replacement.
 *
 * Replay-safe: a transferred row has `user_id` set and `guest_token` NULL,
 * so the same cookie matches nothing the next time. Another guest's rows
 * are filtered out by the token. The cookie itself is cleared by
 * `attachGuestDiagnostic` only after a claim that left nothing behind.
 */
export async function claimGuestProgress(
  newUserId: number,
  deps: ClaimGuestProgressDeps = {
    getConnection: loadDefaultConnection,
    getGuestToken: getGuestId,
  },
): Promise<ClaimGuestProgressResult> {
  if (!Number.isInteger(newUserId) || newUserId <= 0) return EMPTY_CLAIM;

  const guestToken = await deps.getGuestToken();
  if (!guestToken || !isDiagnosticGuestId(guestToken)) return EMPTY_CLAIM;

  const connection = await deps.getConnection();
  try {
    await connection.beginTransaction();

    const sessionRows = await connection.query<SessionListRow>(SQL_LIST_SESSIONS, [
      guestToken,
    ]);
    const sessionIds = sessionRows
      .map((row) => readSqlInt(row.id))
      .filter((id): id is number => id !== null && id > 0);

    const mappingRows = sessionIds.length
      ? await connection.query<MappingListRow>(withIds(SQL_LIST_MAPPINGS, sessionIds), [
          guestToken,
          ...sessionIds,
        ])
      : [];
    const taskIds = [
      ...new Set(
        mappingRows
          .map((row) => readSqlInt(row.taskId))
          .filter((id): id is number => id !== null && id > 0),
      ),
    ];
    const existingTaskRows = taskIds.length
      ? await connection.query<{ id: unknown }>(withIds(SQL_EXISTING_TASKS, taskIds), taskIds)
      : [];
    const existingTaskIds = new Set(
      existingTaskRows
        .map((row) => readSqlInt(row.id))
        .filter((id): id is number => id !== null && id > 0),
    );

    const mappingsBySession = new Map<number, MappingListRow[]>();
    for (const row of mappingRows) {
      const sessionId = readSqlInt(row.sessionId);
      if (sessionId === null) continue;
      const list = mappingsBySession.get(sessionId) ?? [];
      list.push(row);
      mappingsBySession.set(sessionId, list);
    }

    const claimableIds: number[] = [];
    let skippedSessions = 0;
    for (const row of sessionRows) {
      const id = readSqlInt(row.id);
      const tasksNumber = readSqlInt(row.tasksNumber);
      const rightNumber = readSqlInt(row.rightNumber);
      const sessionStatus = readSqlInt(row.sessionStatus);
      if (id === null || id <= 0 || tasksNumber === null || rightNumber === null || sessionStatus === null) {
        skippedSessions += 1;
        continue;
      }
      const mappings = mappingsBySession.get(id) ?? [];
      let unanswered = 0;
      let correct = 0;
      let incorrect = 0;
      let invalidStatus = 0;
      let missingTask = 0;
      for (const mapping of mappings) {
        const status = readSqlInt(mapping.status);
        const taskId = readSqlInt(mapping.taskId);
        if (taskId === null || taskId <= 0 || !existingTaskIds.has(taskId)) missingTask += 1;
        if (status === TASK_STATUS_UNANSWERED) unanswered += 1;
        else if (status === TASK_STATUS_CORRECT) correct += 1;
        else if (status === TASK_STATUS_INCORRECT) incorrect += 1;
        else invalidStatus += 1;
      }
      const snapshot: DiagnosticClaimSnapshot = {
        id,
        tasksNumber,
        rightNumber,
        sessionStatus,
        mappingCount: mappings.length,
        unanswered,
        correct,
        incorrect,
        invalidStatus,
        missingTask,
      };
      if (isClaimableDiagnosticSnapshot(snapshot)) claimableIds.push(id);
      else skippedSessions += 1;
    }

    let taskSessions = 0;
    let taskMappings = 0;
    if (claimableIds.length > 0) {
      const claimedSessions = await connection.execute(
        withIds(SQL_CLAIM_SESSIONS, claimableIds),
        [newUserId, guestToken, ...claimableIds],
      );
      taskSessions = claimedSessions.affectedRows;
      const claimedMappings = await connection.execute(
        withIds(SQL_CLAIM_MAPPINGS, claimableIds),
        [newUserId, guestToken, ...claimableIds],
      );
      taskMappings = claimedMappings.affectedRows;
    }

    const selfScores = await connection.execute(SQL_CLAIM_SELF_SCORES, [
      newUserId,
      guestToken,
    ]);

    const leftover = await connection.query<LeftoverRow>(SQL_LEFTOVER, [
      guestToken,
      guestToken,
    ]);
    const counts = leftover[0];
    const sessionsLeft = countOrBlock(counts?.sessions);
    const mappingsLeft = countOrBlock(counts?.mappings);
    const pendingGuestRows =
      sessionsLeft === null || mappingsLeft === null ? 1 : sessionsLeft + mappingsLeft;

    await connection.commit();

    return {
      claimed: taskSessions > 0 || taskMappings > 0 || selfScores.affectedRows > 0,
      taskSessions,
      taskMappings,
      selfScores: selfScores.affectedRows,
      skippedSessions,
      pendingGuestRows,
    };
  } catch (error) {
    await connection.rollback().catch(() => undefined);
    console.error("claimGuestProgress: unexpected database error", error);
    throw error;
  } finally {
    connection.release();
  }
}
