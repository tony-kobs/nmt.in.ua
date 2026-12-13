import assert from "node:assert/strict";
import test from "node:test";

import {
  LIMIT_ACTION_ACTOR,
  LIMIT_ACTION_IP,
  LIMIT_ACTION_PROXY_STAFF,
  LIMIT_API_ACTOR,
  LIMIT_API_IP,
  LIMIT_AUTH_IP,
  LIMIT_PAGE_ACTOR,
  LIMIT_PAGE_IP,
  budgetCharges,
  classifyRequest,
  isDocumentRequest,
  isRscRequest,
  isServerActionRequest,
  isUncountedRequest,
  takeCharges,
  type BudgetBucket,
} from "./requestBudget";

const ip = "203.0.113.9";

function headers(init: Record<string, string> = {}): Headers {
  return new Headers(init);
}

test("prefetch, next chunks, and public files are not counted", () => {
  assert.equal(
    isUncountedRequest("GET", "/tasks/11", headers({ "next-router-prefetch": "1" })),
    true,
  );
  assert.equal(
    isUncountedRequest("GET", "/", headers({ purpose: "prefetch" })),
    true,
  );
  assert.equal(
    isUncountedRequest("POST", "/tasks/11", headers({ "next-router-prefetch": "1" })),
    false,
  );
  assert.equal(isUncountedRequest("GET", "/_next/static/chunk.js", headers()), true);
  assert.equal(isUncountedRequest("GET", "/landing/hero.webp", headers()), true);
  assert.equal(isUncountedRequest("GET", "/tasks/11", headers()), true);
});

test("document and RSC reads are not blocked", () => {
  assert.equal(classifyRequest("GET", "/tasks/11", headers()), "document");
  assert.equal(isDocumentRequest("GET", "/", headers()), true);
  assert.equal(
    classifyRequest("GET", "/", headers({ rsc: "1" })),
    "rsc",
  );
  assert.equal(isRscRequest(headers({ accept: "text/x-component" })), true);
  assert.deepEqual(
    budgetCharges({
      method: "GET",
      pathname: "/tasks/11",
      headers: headers(),
      ip,
      userId: 7,
    }),
    [],
  );
  assert.deepEqual(
    budgetCharges({
      method: "GET",
      pathname: "/",
      headers: headers({ rsc: "1", "next-url": "/" }),
      ip,
      userId: 7,
    }),
    [],
  );
  const buckets = new Map<string, BudgetBucket>();
  for (let i = 0; i < 400; i += 1) {
    const result = takeCharges(
      buckets,
      budgetCharges({
        method: "GET",
        pathname: "/",
        headers: headers(i % 2 === 0 ? {} : { rsc: "1" }),
        ip,
        userId: 7,
      }),
      1_000,
    );
    assert.equal(result.ok, true);
  }
  assert.equal(buckets.size, 0);
});

test("a non-action POST still uses the page bucket", () => {
  const charges = budgetCharges({
    method: "POST",
    pathname: "/tasks/11",
    headers: headers(),
    ip,
    userId: 7,
  });
  assert.deepEqual(charges, [
    { key: "page:user:7", limit: LIMIT_PAGE_ACTOR },
    { key: `page:ip:${ip}`, limit: LIMIT_PAGE_IP },
  ]);
});

test("a guest document does not spend a bucket", () => {
  const charges = budgetCharges({
    method: "GET",
    pathname: "/welcome",
    headers: headers(),
    ip,
    userId: null,
  });
  assert.deepEqual(charges, []);
});

test("login stays a tight per-IP limit and does not share the page bucket", () => {
  const charges = budgetCharges({
    method: "POST",
    pathname: "/login",
    headers: headers(),
    ip,
    userId: null,
  });
  assert.deepEqual(charges, [{ key: `auth:ip:${ip}`, limit: LIMIT_AUTH_IP }]);
});

test("presence is per user; a webhook only hits the IP ceiling", () => {
  assert.deepEqual(
    budgetCharges({
      method: "POST",
      pathname: "/api/presence",
      headers: headers(),
      ip,
      userId: 7,
    }),
    [
      { key: "api:user:7", limit: LIMIT_API_ACTOR },
      { key: `api:ip:${ip}`, limit: LIMIT_API_IP },
    ],
  );
  for (const pathname of [
    "/api/payments/wayforpay/webhook",
    "/api/marathon/notifications/process",
    "/api/marathon/notifications/health",
  ]) {
    assert.deepEqual(
      budgetCharges({
        method: pathname.endsWith("/health") ? "GET" : "POST",
        pathname,
        headers: headers(),
        ip,
        userId: null,
      }),
      [{ key: `api:ip:${ip}`, limit: LIMIT_API_IP }],
    );
  }
  assert.deepEqual(
    budgetCharges({
      method: "GET",
      pathname: "/api/marathon/stats",
      headers: headers(),
      ip,
      userId: 7,
    }),
    [{ key: `api:ip:${ip}`, limit: LIMIT_API_IP }],
  );
});

test("server actions are a separate backstop and staff get a higher ceiling", () => {
  assert.equal(
    isServerActionRequest("POST", headers({ "next-action": "abc" })),
    true,
  );
  assert.equal(classifyRequest("POST", "/", headers({ "next-action": "abc" })), "action");
  assert.deepEqual(
    budgetCharges({
      method: "POST",
      pathname: "/",
      headers: headers({ "next-action": "abc" }),
      ip,
      userId: 7,
      role: "student",
    }),
    [
      { key: "edge-action:user:7", limit: LIMIT_ACTION_ACTOR },
      { key: `edge-action:ip:${ip}`, limit: LIMIT_ACTION_IP },
    ],
  );
  assert.deepEqual(
    budgetCharges({
      method: "POST",
      pathname: "/",
      headers: headers({ "next-action": "abc" }),
      ip,
      userId: 3,
      role: "admin",
    })[0],
    { key: "edge-action:user:3", limit: LIMIT_ACTION_PROXY_STAFF },
  );
});

test("two students on one IP each get their own action backstop", () => {
  const buckets = new Map<string, BudgetBucket>();
  const now = 1_000_000;
  const actionHeaders = headers({ "next-action": "abc" });
  for (const userId of [1, 2]) {
    for (let i = 0; i < LIMIT_ACTION_ACTOR; i += 1) {
      const result = takeCharges(
        buckets,
        budgetCharges({
          method: "POST",
          pathname: "/",
          headers: actionHeaders,
          ip,
          userId,
          role: "student",
        }),
        now,
      );
      assert.equal(result.ok, true);
    }
  }
  const blocked = takeCharges(
    buckets,
    budgetCharges({
      method: "POST",
      pathname: "/",
      headers: actionHeaders,
      ip,
      userId: 1,
      role: "student",
    }),
    now,
  );
  assert.equal(blocked.ok, false);
  if (!blocked.ok) {
    assert.equal(blocked.key, "edge-action:user:1");
    assert.equal(blocked.count, LIMIT_ACTION_ACTOR);
    assert.ok(blocked.retryAfterSec >= 1);
  }
  const other = takeCharges(
    buckets,
    budgetCharges({
      method: "POST",
      pathname: "/",
      headers: actionHeaders,
      ip,
      userId: 2,
      role: "student",
    }),
    now,
  );
  assert.equal(other.ok, false);
});

test("a full personal action budget does not consume the other student's slot", () => {
  const buckets = new Map<string, BudgetBucket>();
  const now = 1_000_000;
  const actionHeaders = headers({ "next-action": "abc" });
  for (let i = 0; i < LIMIT_ACTION_ACTOR; i += 1) {
    takeCharges(
      buckets,
      budgetCharges({
        method: "POST",
        pathname: "/",
        headers: actionHeaders,
        ip,
        userId: 1,
        role: "student",
      }),
      now,
    );
  }
  const second = takeCharges(
    buckets,
    budgetCharges({
      method: "POST",
      pathname: "/",
      headers: actionHeaders,
      ip,
      userId: 2,
      role: "student",
    }),
    now,
  );
  assert.equal(second.ok, true);
});

test("prefetch does not spend the page budget", () => {
  const buckets = new Map<string, BudgetBucket>();
  const now = 1_000_000;
  for (let i = 0; i < 500; i += 1) {
    const result = takeCharges(
      buckets,
      budgetCharges({
        method: "GET",
        pathname: "/tasks/11",
        headers: headers({ "next-router-prefetch": "1" }),
        ip,
        userId: 7,
      }),
      now,
    );
    assert.equal(result.ok, true);
  }
  assert.equal(buckets.size, 0);
});
