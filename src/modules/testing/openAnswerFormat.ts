/**
 * NMT open answers are numbers: whole or decimal, optionally negative
 * (e.g. `4`, `-35`, `2,5`, `0.25`). The trainer accepts only these characters
 * while typing and only a complete number on submit.
 */

const MINUS_SIGNS = /[−‒–—]/g;

/** What survives from a typed draft: digits, one `,` or `.`, a leading `-`. */
export function cleanNumericDraft(value: string): { text: string; rejected: boolean } {
  const unified = value.replace(MINUS_SIGNS, "-");
  let text = "";
  let separator = false;
  for (const char of unified) {
    if (char >= "0" && char <= "9") {
      text += char;
    } else if ((char === "," || char === ".") && !separator) {
      separator = true;
      text += char;
    } else if (char === "-" && text === "") {
      text = "-";
    }
  }
  return { text, rejected: text !== unified };
}

const COMPLETE_NUMBER = /^-?\d+([.,]\d+)?$/;

/** A finished answer: `12`, `-3,5`, `0.25` — not `-`, `3,` or `,5`. */
export function isCompleteNumber(value: string): boolean {
  return COMPLETE_NUMBER.test(value.trim());
}
