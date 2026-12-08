/**
 * Self-registration checkbox. An unchecked box is absent from the form body.
 * Teacher-created student accounts do not send this field.
 */
export function isTermsConsentChecked(value: unknown): boolean {
  return value === "1" || value === "on" || value === "true" || value === true || value === 1;
}
