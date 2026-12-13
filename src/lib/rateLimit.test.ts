import assert from "node:assert/strict";
import test from "node:test";

import { rateLimitHtml, rateLimitJson } from "./rateLimitResponse";
import {
  budgetKeyType,
  isRateLimited,
  rateLimitSeconds,
  thrownRateLimitSeconds,
} from "./rateLimit";

test("a typed action result and a proxy JSON body both carry the wait", () => {
  assert.equal(rateLimitSeconds({ status: "success" }), null);
  assert.equal(rateLimitSeconds({ status: "rate_limited", retryAfterSec: 12 }), 12);
  assert.equal(isRateLimited({ status: "rate_limited", retryAfterSec: 0 }), false);

  const body = rateLimitJson(9);
  assert.equal(body.includes("Too Many Requests"), false);
  const error = new Error(`An unexpected response was received from the server.\n\n${body}`);
  assert.equal(thrownRateLimitSeconds(error), 9);
  assert.equal(thrownRateLimitSeconds(new Error("Server action failed: 500")), null);
});

test("a document denial is HTML, not the raw text page", () => {
  const html = rateLimitHtml(4);
  assert.match(html, /<!DOCTYPE html>/);
  assert.match(html, /Зачекай 4 с/);
  assert.equal(html.includes("Too Many Requests"), false);
});

test("bucket keys log a type, not an address", () => {
  assert.equal(budgetKeyType("edge-action:user:7"), "user");
  assert.equal(budgetKeyType("api:ip:203.0.113.9"), "ip");
  assert.equal(budgetKeyType("page:guest:203.0.113.9"), "ip");
});
