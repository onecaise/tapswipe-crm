// The email change behind admin-change-email: what the new address must look
// like, and the two writes that move it.
//
// Dependency-free and takes its client as an argument, like provision-user.ts,
// so tests/unit/change-email.test.ts can drive every branch — the rollback
// included — with a fake client and no running stack.
//
// Why there are two writes at all: auth.users.email is the sign-in address and
// the authority, and profiles.email is a denormalised copy of it that Manage
// Users, global search and the payouts pages read (the column comment in
// docs/tapswipe_crm_schema.sql says any email-change flow must write it too).
// GoTrue and Postgres cannot share a transaction, so "one logical operation" is
// done the way create-user does it: Auth first, then the profile, and if the
// profile write fails the Auth change is put back, so the two never disagree.

import { findAuthUserByEmail, isEmail, writeAudit } from "./admin-users.ts";

/** RFC 5321's limit on a whole address. Also keeps the audit detail in bounds. */
export const MAX_EMAIL_LENGTH = 254;

/** What admin-change-email writes to audit_log.action. */
export const EMAIL_CHANGE_AUDIT_ACTION = "user_email_changed";

/** Trimmed and lower-cased, the form create-user stores an address in. */
export function normalizeEmailInput(value: string): string {
  return value.trim().toLowerCase();
}

export type NewEmailResult =
  | { ok: true; email: string }
  | { ok: false; error: string };

/**
 * Decides whether `value` is an address this account can be moved to.
 *
 * `currentEmail` is the account's present sign-in address (auth.users, the
 * authority), or null when only the format is being checked — the function
 * checks the format before it has looked the account up, and the same rule
 * again once it has.
 *
 * DUPLICATED in lib/emails.ts for the browser dialog, which cannot import from
 * supabase/functions. tests/unit/change-email.test.ts imports both and asserts
 * they agree. Change the two together.
 */
export function resolveNewEmail(
  value: unknown,
  currentEmail: string | null,
): NewEmailResult {
  if (typeof value !== "string" || value.trim() === "") {
    return { ok: false, error: "Enter the new email address" };
  }
  const email = normalizeEmailInput(value);
  if (email.length > MAX_EMAIL_LENGTH || !isEmail(email)) {
    return { ok: false, error: "That is not a valid email address" };
  }
  if (currentEmail !== null && email === normalizeEmailInput(currentEmail)) {
    return { ok: false, error: "That is already this user's email" };
  }
  return { ok: true, email };
}

/** What audit_log.detail holds for one change. JSON, so it parses back. */
export function emailChangeAuditDetail(
  oldEmail: string,
  newEmail: string,
): string {
  return JSON.stringify({ old_email: oldEmail, new_email: newEmail });
}

/**
 * The surface of the service-role client this needs. Structural, for the same
 * reason as the types in admin-users.ts.
 */
type ChangeEmailAdminClient = {
  auth: {
    admin: {
      updateUserById: (
        id: string,
        attributes: { email: string; email_confirm: boolean },
      ) => PromiseLike<{ error: unknown }>;
      listUsers: (params: { page: number; perPage: number }) => PromiseLike<{
        data: { users?: { id: string; email?: string | null }[] } | null;
        error: unknown;
      }>;
    };
  };
  from: (table: string) => {
    update: (values: Record<string, unknown>) => {
      eq: (
        column: string,
        value: string,
      ) => {
        select: (columns: string) => PromiseLike<{
          data: unknown[] | null;
          error: unknown;
        }>;
      };
    };
    insert: (row: Record<string, unknown>) => PromiseLike<{ error: unknown }>;
  };
};

export type ChangeEmailInput = {
  userId: string;
  /** auth.users.email as read just before the change. */
  oldEmail: string;
  /** Already through resolveNewEmail. */
  newEmail: string;
};

export type ChangeEmailResult =
  | { outcome: "changed"; auditWriteFailed: boolean }
  | { outcome: "conflict"; message: string }
  | {
      outcome: "failed";
      status: number;
      message: string;
      /**
       * Set only when the profile write failed AND putting the Auth address back
       * failed too: the one state where the two copies disagree. The message
       * says which holds what, so an admin can finish it by hand.
       */
      rollbackFailed?: boolean;
    };

const TAKEN = "Another user already signs in with that email";

function messageOf(error: unknown): string {
  return typeof error === "object" && error !== null && "message" in error
    ? String((error as { message: unknown }).message)
    : "unknown error";
}

/**
 * GoTrue's refusal of an address another account holds. The duplicate check
 * below normally gets there first; this is the race where an account took the
 * address between that check and the update.
 */
function isEmailTaken(error: unknown): boolean {
  if (typeof error !== "object" || error === null) return false;
  const { code, status } = error as { code?: unknown; status?: unknown };
  return code === "email_exists" ||
    (status === 422 && /already/i.test(messageOf(error)));
}

/**
 * Moves an account to a new sign-in address: auth.users, then profiles.email,
 * then one audit row.
 *
 * Changes nothing else: no password, no role, no agent number, no rate, no
 * must_change_password. email_confirm: true marks the new address confirmed, so
 * GoTrue neither sends a confirmation email nor waits for one.
 *
 * Call only once the caller is known to be an active admin and the target to
 * exist — this is the service-role half.
 */
export async function changeUserEmail(
  supabaseAdmin: ChangeEmailAdminClient,
  actorId: string,
  input: ChangeEmailInput,
): Promise<ChangeEmailResult> {
  const { userId, oldEmail, newEmail } = input;

  // Before the update, so a taken address is refused with nothing changed and a
  // clear message, rather than through whatever GoTrue says.
  const lookup = await findAuthUserByEmail(supabaseAdmin, newEmail);
  if (!lookup.ok) {
    return {
      outcome: "failed",
      status: 500,
      message: `Could not check whether that email is in use: ${lookup.error}`,
    };
  }
  if (lookup.user && lookup.user.id !== userId) {
    return { outcome: "conflict", message: TAKEN };
  }

  const { error: authError } = await supabaseAdmin.auth.admin.updateUserById(
    userId,
    { email: newEmail, email_confirm: true },
  );
  if (authError) {
    if (isEmailTaken(authError)) {
      return { outcome: "conflict", message: TAKEN };
    }
    return {
      outcome: "failed",
      status: 500,
      message: `Could not change the login email: ${messageOf(authError)}`,
    };
  }

  // .select so a write that matched no row is seen as the failure it is, not
  // read as success because there was no error.
  const { data: updated, error: profileError } = await supabaseAdmin
    .from("profiles")
    .update({ email: newEmail })
    .eq("id", userId)
    .select("id");

  if (profileError || !updated || updated.length !== 1) {
    const reason = profileError ? messageOf(profileError) : "no profile row";
    const { error: undoError } = await supabaseAdmin.auth.admin.updateUserById(
      userId,
      { email: oldEmail, email_confirm: true },
    );
    if (undoError) {
      return {
        outcome: "failed",
        status: 500,
        rollbackFailed: true,
        message:
          `The login email was changed to ${newEmail} but the profile could ` +
          `not be updated (${reason}), and changing the login back to ` +
          `${oldEmail} also failed (${messageOf(undoError)}). The user now ` +
          `signs in with ${newEmail}; the profile still shows ${oldEmail}.`,
      };
    }
    return {
      outcome: "failed",
      status: 500,
      message:
        `Could not update the profile (${reason}). The login email was put ` +
        `back; nothing changed.`,
    };
  }

  // Best-effort, like every other admin user function: the change has happened
  // at the Auth layer and in the profile, and undoing it over a missing log line
  // would be the worse outcome. A failure is reported, never swallowed.
  const auditError = await writeAudit(
    supabaseAdmin,
    actorId,
    EMAIL_CHANGE_AUDIT_ACTION,
    userId,
    emailChangeAuditDetail(oldEmail, newEmail),
  );

  return { outcome: "changed", auditWriteFailed: auditError !== null };
}
