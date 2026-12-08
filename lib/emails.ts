/**
 * The Change email dialog's check on a new sign-in address, so an obvious
 * mistake is caught before the round trip. admin-change-email is the boundary
 * and applies the same rule again.
 *
 * DUPLICATED from supabase/functions/_shared/change-email.ts (resolveNewEmail),
 * because browser code cannot import from supabase/functions and a Deno
 * function cannot import from lib/. tests/unit/change-email.test.ts imports
 * both and asserts they agree. Change the two together.
 */

export const MAX_EMAIL_LENGTH = 254;

export type NewEmailResult =
  | { ok: true; email: string }
  | { ok: false; error: string };

/** Trimmed and lower-cased, the form an address is stored in. */
export function normalizeEmailInput(value: string): string {
  return value.trim().toLowerCase();
}

export function resolveNewEmail(
  value: unknown,
  currentEmail: string | null,
): NewEmailResult {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, error: "Enter the new email address" };
  }
  const email = normalizeEmailInput(value);
  if (
    email.length > MAX_EMAIL_LENGTH ||
    !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)
  ) {
    return { ok: false, error: "That is not a valid email address" };
  }
  if (currentEmail !== null && email === normalizeEmailInput(currentEmail)) {
    return { ok: false, error: "That is already this user's email" };
  }
  return { ok: true, email };
}
