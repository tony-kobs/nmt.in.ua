import "server-only";

import { headers } from "next/headers";
import {
  BUDGET_WINDOW_MS,
  LIMIT_ACTION_ACTOR,
  LIMIT_ACTION_CONTENT_STAFF,
  takeCharges,
  type BudgetBucket,
} from "@/lib/requestBudget";
import {
  budgetKeyType,
  isContentStaffRole,
  logRateLimit,
  pathForLog,
  type RateLimitLogEvent,
} from "@/lib/rateLimit";

const buckets = new Map<string, BudgetBucket>();

export type ContentActor = {
  id: number;
  role: string;
  realRole?: string;
};

export type ActionBudgetVerdict =
  | { ok: true }
  | { ok: false; retryAfterSec: number };

/**
 * Per-user budget for a content-editing server action.
 * Teacher, admin, and developer get LIMIT_ACTION_CONTENT_STAFF.
 * The proxy does not spend this bucket: a proxy 429 never becomes an action result.
 */
export function takeContentActionBudget(
  input: {
    userId: number;
    role: string | null;
    action: string;
    path: string | null;
    now?: number;
    buckets?: Map<string, BudgetBucket>;
  },
  write?: (event: RateLimitLogEvent) => void,
): ActionBudgetVerdict {
  const map = input.buckets ?? buckets;
  const now = input.now ?? Date.now();
  const limit = isContentStaffRole(input.role)
    ? LIMIT_ACTION_CONTENT_STAFF
    : LIMIT_ACTION_ACTOR;
  const charges = [{ key: `content:user:${input.userId}`, limit }];
  const verdict = takeCharges(map, charges, now);
  if (verdict.ok) return { ok: true };
  const event: RateLimitLogEvent = {
    keyType: budgetKeyType(verdict.key),
    userId: input.userId,
    role: input.role,
    path: input.path,
    action: input.action,
    count: verdict.count,
    limit: verdict.limit,
    windowMs: BUDGET_WINDOW_MS,
  };
  if (write) write(event);
  else logRateLimit(event);
  return { ok: false, retryAfterSec: verdict.retryAfterSec };
}

async function requestPath(): Promise<string | null> {
  try {
    const incoming = await headers();
    return pathForLog(
      incoming.get("x-pathname") ?? incoming.get("next-url"),
    );
  } catch {
    return null;
  }
}

export async function consumeContentAction(
  user: ContentActor,
  action: string,
): Promise<ActionBudgetVerdict> {
  return takeContentActionBudget({
    userId: user.id,
    role: user.realRole ?? user.role,
    action,
    path: await requestPath(),
  });
}
