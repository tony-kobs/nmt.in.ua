import assert from "node:assert/strict";
import test from "node:test";

import { isTermsConsentChecked } from "./termsConsent";

test("terms consent is off unless the registration checkbox is sent", () => {
  assert.equal(isTermsConsentChecked(null), false);
  assert.equal(isTermsConsentChecked(undefined), false);
  assert.equal(isTermsConsentChecked(""), false);
  assert.equal(isTermsConsentChecked("0"), false);
  assert.equal(isTermsConsentChecked("false"), false);
  assert.equal(isTermsConsentChecked("1"), true);
  assert.equal(isTermsConsentChecked("on"), true);
  assert.equal(isTermsConsentChecked("true"), true);
  assert.equal(isTermsConsentChecked(true), true);
  assert.equal(isTermsConsentChecked(1), true);
});
