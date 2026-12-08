import assert from "node:assert/strict";
import test from "node:test";

import { cleanNumericDraft, isCompleteNumber } from "./openAnswerFormat";

test("letters and symbols never reach the draft, and the user is told", () => {
  assert.deepEqual(cleanNumericDraft('абв !"№'), { text: "", rejected: true });
  assert.deepEqual(cleanNumericDraft("12a"), { text: "12", rejected: true });
  assert.deepEqual(cleanNumericDraft("1 2"), { text: "12", rejected: true });
  assert.deepEqual(cleanNumericDraft("3e5"), { text: "35", rejected: true });
});

test("numbers as typed in the NMT pass unchanged", () => {
  for (const value of ["", "4", "-35", "2,5", "0.25", "-", "3,"]) {
    assert.deepEqual(cleanNumericDraft(value), { text: value, rejected: false }, value);
  }
});

test("one decimal separator and a minus only at the start", () => {
  assert.deepEqual(cleanNumericDraft("1,2,3"), { text: "1,23", rejected: true });
  assert.deepEqual(cleanNumericDraft("1.2,3"), { text: "1.23", rejected: true });
  assert.deepEqual(cleanNumericDraft("5-"), { text: "5", rejected: true });
  assert.deepEqual(cleanNumericDraft("--5"), { text: "-5", rejected: true });
});

test("a typographic minus counts as a minus", () => {
  assert.deepEqual(cleanNumericDraft("−35"), { text: "-35", rejected: false });
});

test("only a complete number can be submitted", () => {
  for (const ok of ["4", "-35", "2,5", "0.25", " 7 "]) assert.equal(isCompleteNumber(ok), true, ok);
  for (const bad of ["", "-", "3,", ",5", "1,2,3", "abc", "1e3"]) assert.equal(isCompleteNumber(bad), false, bad);
});
