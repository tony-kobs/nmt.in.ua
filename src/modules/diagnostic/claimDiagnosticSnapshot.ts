import { SESSION_STATUS_COMPLETED, SESSION_STATUS_CREATED } from "@/modules/sessions/types";
import { DIAGNOSTIC_TOTAL_QUESTIONS } from "./diagnosticProgress";

/**
 * Guest ids minted by `getOrCreateGuestId` are UUID v4. Anything else is not
 * a diagnostic owner we issued, so a claim must not touch the database.
 */
const GUEST_ID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export function isDiagnosticGuestId(value: string): boolean {
  return GUEST_ID_RE.test(value);
}

/**
 * One guest diagnostic attempt plus the answer rows already stored for it.
 * The chosen letter is not kept — `checkDiagnosticAnswer` writes only the
 * status — so a claim can check shape and totals, not re-grade.
 */
export type DiagnosticClaimSnapshot = {
  id: number;
  tasksNumber: number;
  rightNumber: number;
  sessionStatus: number;
  mappingCount: number;
  unanswered: number;
  correct: number;
  incorrect: number;
  invalidStatus: number;
  missingTask: number;
};

function isWhole(value: number): boolean {
  return Number.isInteger(value);
}

/**
 * Accepts a session the diagnostic server actions could have written:
 * type is already filtered to 5 by the query; here we check the cap of 10,
 * legal statuses, a real task for every row, and — once finished — that the
 * stored score matches the answer rows.
 *
 * An in-progress attempt keeps `tasks_number` at 10 and `right_number` at 0
 * until finish, so those two fields are not compared to the live answers.
 */
export function isClaimableDiagnosticSnapshot(row: DiagnosticClaimSnapshot): boolean {
  if (!isWhole(row.id) || row.id <= 0) return false;
  if (
    !isWhole(row.tasksNumber) ||
    row.tasksNumber < 1 ||
    row.tasksNumber > DIAGNOSTIC_TOTAL_QUESTIONS
  ) {
    return false;
  }
  if (
    !isWhole(row.rightNumber) ||
    row.rightNumber < 0 ||
    row.rightNumber > row.tasksNumber
  ) {
    return false;
  }
  if (
    row.sessionStatus !== SESSION_STATUS_COMPLETED &&
    row.sessionStatus !== SESSION_STATUS_CREATED
  ) {
    return false;
  }
  if (
    !isWhole(row.mappingCount) ||
    row.mappingCount < 1 ||
    row.mappingCount > DIAGNOSTIC_TOTAL_QUESTIONS
  ) {
    return false;
  }
  if (
    !isWhole(row.unanswered) ||
    !isWhole(row.correct) ||
    !isWhole(row.incorrect) ||
    !isWhole(row.invalidStatus) ||
    !isWhole(row.missingTask)
  ) {
    return false;
  }
  if (row.invalidStatus !== 0 || row.missingTask !== 0) return false;
  if (row.unanswered + row.correct + row.incorrect !== row.mappingCount) return false;
  if (row.unanswered < 0 || row.correct < 0 || row.incorrect < 0) return false;

  if (row.sessionStatus === SESSION_STATUS_COMPLETED) {
    if (row.unanswered !== 0) return false;
    if (row.mappingCount !== row.tasksNumber) return false;
    if (row.correct !== row.rightNumber) return false;
  }

  return true;
}

export function readSqlInt(value: unknown): number | null {
  if (typeof value === "number" && Number.isInteger(value)) return value;
  if (typeof value === "string" && /^-?\d+$/.test(value)) return Number(value);
  return null;
}
