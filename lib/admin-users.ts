import { createClient } from "@/lib/supabase/client";
import { invokeEdgeFunction } from "@/lib/edge-functions";

/**
 * Client-side plumbing for the three admin Edge Functions.
 *
 * The functions themselves are the security boundary — each verifies the caller
 * is an active admin server-side before doing anything. Nothing here is a check;
 * the UI only hides what a non-admin cannot use anyway, which master plan §8
 * calls a UX nicety and not a boundary.
 */

export type CreatedUser = {
  user_id: string;
  email: string;
  /**
   * The password the account signs in with — the one the admin typed, echoed
   * back so the success screen shows what was actually set rather than what the
   * form thinks it sent. Never persisted, here or anywhere, so Reset password on
   * the users list is the only way to issue another.
   *
   * Still named `temporary_password` because that is what it is: the profiles
   * row lands with must_change_password = true, so it survives one sign-in.
   */
  temporary_password: string;
  /**
   * Set when create-user finished an account an earlier attempt left half-built
   * — an auth.users row with no profiles row — instead of refusing the address
   * as taken. The account is complete either way; this is why an address the
   * admin may have just been told already existed went through.
   */
  resumedOrphanedAuthUser?: boolean;
  auditWriteFailed?: boolean;
  /**
   * Set when the account was created but set_rep_identity() did not store the
   * legal names, with the database's own message. The account is complete;
   * the names have to be entered from Manage Users.
   */
  identityWriteFailed?: boolean;
  identityWriteError?: string;
};

/**
 * The cap on a rep's legal name and LLC legal name. set_rep_identity() and the
 * profiles CHECKs enforce it in SQL, REP_IDENTITY_MAX_LENGTH in
 * _shared/admin-users.ts in the Edge Functions. A third copy because this file
 * is browser code; tests/unit/rep-identity.test.ts pins all three together.
 */
export const REP_IDENTITY_MAX_LENGTH = 200;

export type ResetPassword = {
  user_id: string;
  temporary_password: string;
  forcedChangeFlagFailed?: boolean;
  auditWriteFailed?: boolean;
};

export type ChangedEmail = {
  user_id: string;
  old_email: string;
  /** The address now stored, trimmed and lower-cased. */
  email: string;
  auditWriteFailed?: boolean;
};

/**
 * Invokes one of the admin Edge Functions and returns the server's own error
 * message.
 *
 * The unwrapping this used to do inline now lives in lib/edge-functions.ts. It
 * moved because the document panel needed exactly the same thing and shipped
 * without it — reporting "Edge Function returned a non-2xx status code" for a
 * deactivated account, a record that wasn't the caller's, and a real fault
 * alike. Kept as a named wrapper so the admin screens still read as calling one
 * thing.
 */
export async function callAdminFunction<T>(
  name: string,
  body: Record<string, unknown>,
): Promise<{ data: T | null; error: string | null; status?: number }> {
  return invokeEdgeFunction<T>(
    createClient(),
    name,
    body,
    "Edge Function returned a non-2xx status code",
  );
}
