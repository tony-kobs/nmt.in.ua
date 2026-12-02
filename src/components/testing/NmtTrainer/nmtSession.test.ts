import assert from "node:assert/strict";
import test from "node:test";

import {
  buildMatchAnswer,
  clampTaskIndex,
  finishConfirmMessage,
  formatNmtClock,
  matchLetterAt,
} from "./nmtSession";

test("formatNmtClock pads and never goes negative", () => {
  assert.equal(formatNmtClock(0), "00:00");
  assert.equal(formatNmtClock(65), "01:05");
  assert.equal(formatNmtClock(-4), "00:00");
  assert.equal(formatNmtClock(3600), "60:00");
});

test("clampTaskIndex rejects steps outside the paper", () => {
  assert.equal(clampTaskIndex(0, 22), 0);
  assert.equal(clampTaskIndex(21, 22), 21);
  assert.equal(clampTaskIndex(-1, 22), null);
  assert.equal(clampTaskIndex(22, 22), null);
  assert.equal(clampTaskIndex(0, 0), null);
});

test("matchLetterAt reads a stored or Cyrillic pair", () => {
  assert.equal(matchLetterAt("1b;2d;3a", 2), "d");
  assert.equal(matchLetterAt("1Б;2Г;3А", 1), "b");
  assert.equal(matchLetterAt("", 1), "");
});

test("buildMatchAnswer waits until every row has a letter", () => {
  assert.equal(buildMatchAnswer(["a", "b", ""]), null);
  assert.equal(buildMatchAnswer(["a", "c", "e"]), "1a;2c;3e");
});

test("finish dialog says how many tasks are answered and what happens to the rest", async () => {
  const { createTranslator } = await import("next-intl");
  const messages = {
    uk: (await import("../../../../messages/uk.json")).default,
    en: (await import("../../../../messages/en.json")).default,
    de: (await import("../../../../messages/de.json")).default,
  };
  const say = (locale: keyof typeof messages, answered: number, total: number) =>
    finishConfirmMessage(
      createTranslator({ locale, messages: messages[locale], namespace: "nmtTrainer" }),
      answered,
      total,
    );

  assert.equal(say("uk", 22, 22), "Ви відповіли на 22 із 22 завдань.");
  assert.equal(
    say("uk", 21, 22),
    "Ви відповіли на 21 із 22 завдань. 1 завдання без відповіді буде зараховано як неправильне.",
  );
  assert.match(say("uk", 19, 22), /3 завдання без відповіді буде зараховано як неправильні\.$/);
  assert.match(say("uk", 0, 22), /22 завдання без відповіді/);
  assert.match(say("uk", 17, 22), /5 завдань без відповіді/);
  assert.equal(
    say("en", 21, 22),
    "You have answered 21 of 22 tasks. 1 unanswered task will count as wrong.",
  );
  assert.match(say("en", 2, 22), /20 unanswered tasks will count as wrong\.$/);
  assert.equal(say("de", 22, 22), "Du hast 22 von 22 Aufgaben beantwortet.");
  assert.match(say("de", 20, 22), /2 unbeantwortete Aufgaben werden als falsch gewertet\.$/);
});

test("finish dialog buttons and title exist in every language", async () => {
  for (const locale of ["uk", "en", "de"]) {
    const nmt = (await import(`../../../../messages/${locale}.json`)).default.nmtTrainer;
    for (const key of ["finishConfirmTitle", "continueTest", "finishTest"]) {
      assert.ok(nmt[key]?.trim(), `${locale}.nmtTrainer.${key}`);
    }
    assert.notEqual(nmt.continueTest, nmt.finishTest, locale);
  }
});
