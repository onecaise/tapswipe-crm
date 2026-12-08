// Changes the address an account signs in with, for an admin fixing a rep's
// login email.
//
// The address lives twice: auth.users.email (GoTrue, the authority) and
// profiles.email (the denormalised copy Manage Users and search read). Both are
// written, Auth first; if the profile write fails the Auth change is put back.
// The two writes and the rollback live in _shared/change-email.ts.
//
// The new address is marked confirmed (email_confirm: true): no confirmation
// email goes to it and none is waited for. Nothing else about the account
// changes: not the password, the role, the agent number, any rate, or
// must_change_password.
//
// Sessions are left alone. GoTrue's admin update revokes nothing for an email
// change (only a password change logs a user out), so the user stays signed in
// wherever they already are; their next sign-in must use the new address, with
// the same password.
//
// verify_jwt = false in config.toml, so this function authenticates the caller
// itself — withSupabase({ auth: "user" }) rejects a missing or invalid JWT
// before the handler runs.

import "@supabase/functions-js/edge-runtime.d.ts";
import { withSupabase } from "@supabase/server";

import {
  callerIsActive,
  callerIsAdmin,
  isUuid,
  json,
} from "../_shared/admin-users.ts";
import { changeUserEmail, resolveNewEmail } from "../_shared/change-email.ts";

export default {
  fetch: withSupabase({ auth: "user" }, async (req, ctx) => {
    if (req.method !== "POST") {
      return json({ error: "Method not allowed" }, 405);
    }

    const actorId = ctx.userClaims?.id;
    if (!actorId) {
      return json({ error: "Not authenticated" }, 401);
    }

    // Both through the caller-scoped client, so the database decides.
    // callerIsActive first so a deactivated admin is told the real reason.
    if (!(await callerIsActive(ctx.supabase))) {
      return json({ error: "Account is not active" }, 403);
    }
    if (!(await callerIsAdmin(ctx.supabase))) {
      return json({ error: "Admin only" }, 403);
    }

    let body: Record<string, unknown>;
    try {
      body = await req.json();
    } catch {
      return json({ error: "Body must be JSON" }, 400);
    }

    const { user_id: userId, email: rawEmail } = body;
    if (!isUuid(userId)) {
      return json({ error: "user_id must be a uuid" }, 400);
    }

    // The format, before any lookup. The "same as now" rule needs the current
    // address and is applied again below once it is known.
    const format = resolveNewEmail(rawEmail, null);
    if (!format.ok) {
      return json({ error: format.error }, 400);
    }

    // Through the caller-scoped client, so the database confirms the row exists
    // and is visible rather than this code assuming it. No self-target guard:
    // an admin correcting their own address locks nobody out, and another
    // admin's is allowed too (the UI confirms by name first).
    const { data: target, error: lookupError } = await ctx.supabase
      .from("profiles")
      .select("id")
      .eq("id", userId)
      .maybeSingle();

    if (lookupError || !target) {
      return json({ error: "User not found" }, 404);
    }

    // Authorization settled — service role from here. The current address is
    // read from Auth, the authority, not from the profile copy.
    const { data: authData, error: authLookupError } = await ctx.supabaseAdmin
      .auth.admin.getUserById(userId);
    if (authLookupError || !authData?.user) {
      return json({ error: "User not found" }, 404);
    }
    const oldEmail = authData.user.email ?? "";
    if (oldEmail === "") {
      return json({ error: "This account has no login email to change" }, 409);
    }

    const resolved = resolveNewEmail(rawEmail, oldEmail);
    if (!resolved.ok) {
      return json({ error: resolved.error }, 400);
    }

    const result = await changeUserEmail(ctx.supabaseAdmin, actorId, {
      userId,
      oldEmail,
      newEmail: resolved.email,
    });

    if (result.outcome === "conflict") {
      return json({ error: result.message }, 409);
    }
    if (result.outcome === "failed") {
      return json(
        {
          error: result.message,
          rollbackFailed: result.rollbackFailed ? true : undefined,
        },
        result.status,
      );
    }

    return json({
      user_id: userId,
      old_email: oldEmail,
      email: resolved.email,
      // Non-fatal: the address HAS changed. Surfaced so it is not silent.
      auditWriteFailed: result.auditWriteFailed ? true : undefined,
    });
  }),
};

/* To invoke locally:

  1. Run `supabase start` and `supabase functions serve`
  2. Sign in as an admin to get an access token, then:

  curl -i --location --request POST 'http://127.0.0.1:54321/functions/v1/admin-change-email' \
    --header 'Authorization: Bearer <ADMIN_ACCESS_TOKEN>' \
    --header 'Content-Type: application/json' \
    --data '{"user_id":"<TARGET_USER_ID>","email":"someone@example.test"}'

  Expected: 200 with { user_id, old_email, email }
            400 if email is blank, malformed, or already this user's
            404 if no such user
            409 if another account already signs in with that email
            403 if the caller is not an active admin
            401 if there is no valid JWT
*/
