// The admin user Edge Functions, against a real running stack.
//
// These belong here rather than in tests/rls for reasons PGlite cannot work
// around: the functions are Deno, they authenticate the JWT themselves, they
// reach the database through PostgREST, and — the point of the whole suite — the
// deactivation test needs GoTrue to actually refuse a password sign-in. None of
// that exists in an in-process Postgres.
//
// Two assertions matter most, and they are the two the rest of the app cannot
// make on its own:
//
//   1. A non-admin calling any of the three directly is rejected. The UI hides
//      these controls, but hiding is not a boundary — anyone with a session can
//      POST to a function URL.
//   2. A deactivated rep cannot log in *even with the correct password*. That is
//      the difference between deactivation and a UI flag, and it is invisible to
//      any test that only checks profiles.is_active.

import { afterAll, beforeAll, describe, expect, it } from "vitest";

import {
  PASSWORD,
  PERSONA_EMAILS,
  adminClient,
  anonClient,
  deleteUserCompletely,
  skipWhenFunctionsDown,
  invoke,
  provisionFixtures,
  userClient,
  warmFunctions,
  teardownFixtures,
  type Fixtures,
} from "./helpers/stack";

const FUNCTIONS = [
  "create-user",
  "deactivate-user",
  "admin-reset-password",
  "admin-change-email",
] as const;

/**
 * The password these tests set on the accounts they create.
 *
 * create-user takes the admin's chosen password now rather than generating one,
 * so every body below has to carry one — and a body missing it is a 400, which
 * is exactly the "403 is really a 400 in disguise" failure VALID_BODY exists to
 * rule out. Deliberately not the fixtures' PASSWORD: these are different
 * accounts, and reusing it would let a sign-in assertion pass against the wrong
 * one.
 */
const CHOSEN_PASSWORD = "live-chosen-password-456";

/** A syntactically valid body per function, so a 403 is never a 400 in disguise. */
const VALID_BODY: Record<(typeof FUNCTIONS)[number], Record<string, unknown>> =
  {
    "create-user": {
      full_name: "Should Not Exist",
      email: "live-should-not-exist@tapswipe.test",
      role: "agent",
      password: CHOSEN_PASSWORD,
    },
    "deactivate-user": {
      user_id: "00000000-0000-4000-8000-000000000000",
      is_active: false,
    },
    "admin-reset-password": {
      user_id: "00000000-0000-4000-8000-000000000000",
    },
    "admin-change-email": {
      user_id: "00000000-0000-4000-8000-000000000000",
      email: "live-should-not-change@example.test",
    },
  };

let fixtures: Fixtures;

/** Ad-hoc accounts created by these tests, cleaned up in afterAll. */
const createdUserIds: string[] = [];

/** True only when functions are down and ALLOW_SKIPPED_FUNCTION_TESTS=1: every test here then skips. */
const FUNCTIONS_DOWN = skipWhenFunctionsDown();

beforeAll(async () => {
  // The run-level gate (tests/live/helpers/global-setup.ts) has already
  // failed the run if the functions runtime is down, unless the opt-in is set.
  if (FUNCTIONS_DOWN) return;
  // Before any assertion about status codes — see warmFunctions. The first
  // invocation of a function makes the runtime restart, which 502s whatever is
  // in flight and would read as "the function returns 502 instead of 403".
  await warmFunctions(FUNCTIONS);
  fixtures = await provisionFixtures();
});

afterAll(async () => {
  for (const id of createdUserIds) {
    await deleteUserCompletely(id);
  }
  await teardownFixtures();
});

describe("every admin function rejects a caller who is not an active admin", () => {
  for (const name of FUNCTIONS) {
    it(`${name} rejects an agent's token with 403`, async () => {
      const response = await invoke(
        name,
        VALID_BODY[name],
        fixtures.tokens.owner,
      );

      expect(response.status, response.raw).toBe(403);
      expect(String(response.body.error)).toMatch(/admin/i);
    });

    it(`${name} rejects a deactivated agent's token with 403`, async () => {
      // A different rejection from the one above, and worth its own assertion:
      // this token is valid and its account exists, it is simply switched off.
      const response = await invoke(
        name,
        VALID_BODY[name],
        fixtures.tokens.deactivated,
      );

      expect(response.status, response.raw).toBe(403);
      expect(String(response.body.error)).toMatch(/not active/i);
    });

    it(`${name} rejects an unauthenticated caller with 401`, async () => {
      const response = await invoke(name, VALID_BODY[name]);

      expect(response.status, response.raw).toBe(401);
    });

    it(`${name} left nothing behind after refusing`, async () => {
      // The rejection has to happen *before* any privileged work. If a function
      // checked authorization after calling supabaseAdmin, the tests above would
      // still see a 403 while the side effect had already landed.
      const admin = adminClient();
      const { data } = await admin
        .from("audit_log")
        .select("id")
        .eq("row_id", "00000000-0000-4000-8000-000000000000");
      expect(data ?? []).toEqual([]);

      const { data: users } = await admin.auth.admin.listUsers({
        perPage: 1000,
      });
      expect(
        (users?.users ?? []).some(
          (user) => user.email === "live-should-not-exist@tapswipe.test",
        ),
      ).toBe(false);
    });
  }
});

describe("a deactivated user cannot log in, even with the right password", () => {
  it("refuses the correct password once deactivated, and accepts it again after", async () => {
    const email = PERSONA_EMAILS.owner;
    const signIn = () =>
      anonClient().auth.signInWithPassword({ email, password: PASSWORD });

    // 1. Baseline. Without this the later failure could be a wrong password, a
    //    wrong email, or a broken fixture — and the test would "pass" for a
    //    reason that has nothing to do with deactivation.
    const before = await signIn();
    expect(before.error, "the correct password should work to begin with").toBe(
      null,
    );
    expect(before.data.session).not.toBeNull();

    // 2. Deactivate through the function, not by writing is_active directly.
    //    Setting the flag alone would leave login working, which is the whole
    //    gap this function exists to close.
    const off = await invoke(
      "deactivate-user",
      { user_id: fixtures.userIds.owner, is_active: false },
      fixtures.tokens.admin,
    );
    expect(off.status, off.raw).toBe(200);

    // 3. The assertion. Same email, same correct password, now refused by
    //    GoTrue — not by RLS, not by the UI.
    const during = await signIn();
    expect(
      during.error,
      "a deactivated user must not be able to sign in",
    ).not.toBeNull();
    expect(during.data.session).toBeNull();

    // 4. And back. This is what proves step 3 was the ban rather than something
    //    that had broken the account permanently.
    const on = await invoke(
      "deactivate-user",
      { user_id: fixtures.userIds.owner, is_active: true },
      fixtures.tokens.admin,
    );
    expect(on.status, on.raw).toBe(200);

    const after = await signIn();
    expect(after.error, "reactivation should restore sign-in").toBe(null);
    expect(after.data.session).not.toBeNull();
  });

  it("sets and clears profiles.is_active alongside the ban", async () => {
    const admin = adminClient();
    const readFlag = async () => {
      const { data } = await admin
        .from("profiles")
        .select("is_active")
        .eq("id", fixtures.userIds.intruder)
        .single();
      return data?.is_active;
    };

    await invoke(
      "deactivate-user",
      { user_id: fixtures.userIds.intruder, is_active: false },
      fixtures.tokens.admin,
    );
    expect(await readFlag()).toBe(false);

    await invoke(
      "deactivate-user",
      { user_id: fixtures.userIds.intruder, is_active: true },
      fixtures.tokens.admin,
    );
    expect(await readFlag()).toBe(true);
  });

  it("refuses to deactivate the caller's own account", async () => {
    const response = await invoke(
      "deactivate-user",
      { user_id: fixtures.userIds.admin, is_active: false },
      fixtures.tokens.admin,
    );

    expect(response.status, response.raw).toBe(409);
    // The guard that keeps "zero active admins" unreachable.
    expect(String(response.body.error)).toMatch(/your own account/i);
  });

  it("404s on a user that does not exist", async () => {
    const response = await invoke(
      "deactivate-user",
      { user_id: "00000000-0000-4000-8000-000000000000", is_active: false },
      fixtures.tokens.admin,
    );

    expect(response.status, response.raw).toBe(404);
  });
});

describe("create-user", () => {
  const email = "live-created-rep@tapswipe.test";

  it("creates an account whose password is the one the admin chose", async () => {
    const response = await invoke(
      "create-user",
      {
        full_name: "Live Created Rep",
        email,
        role: "agent",
        password: CHOSEN_PASSWORD,
      },
      fixtures.tokens.admin,
    );

    expect(response.status, response.raw).toBe(201);

    const userId = String(response.body.user_id);
    const temporaryPassword = String(response.body.temporary_password);
    createdUserIds.push(userId);

    // Echoed back unchanged. The response used to carry a generated password,
    // and asserting only its length would not notice the function quietly
    // ignoring the chosen one and setting something else — which is precisely
    // the failure that would leave an admin reading out a password that does
    // not work.
    expect(temporaryPassword).toBe(CHOSEN_PASSWORD);

    // The profile row is what makes the account usable at all — an auth user
    // without one lands on /auth/error?error=no-profile forever.
    const admin = adminClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("full_name, role, is_active, must_change_password")
      .eq("id", userId)
      .single();

    expect(profile).toMatchObject({
      full_name: "Live Created Rep",
      role: "agent",
      is_active: true,
      // Set so the (app) layout diverts them until they choose their own.
      must_change_password: true,
    });

    // The end-to-end point of the whole function: the credential signs in.
    // Asserting only the 201 would not catch a password that was returned but
    // never actually set on the account. Sent as the literal the admin typed
    // rather than as the echoed value, so a function that echoed the body back
    // while setting something else cannot pass this pair.
    const signIn = await anonClient().auth.signInWithPassword({
      email,
      password: CHOSEN_PASSWORD,
    });
    expect(signIn.error, "the chosen password should sign in").toBe(null);

    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, action, table_name, row_id")
      .eq("row_id", userId);
    expect(audit).toEqual([
      {
        actor_id: fixtures.userIds.admin,
        action: "create_user",
        table_name: "profiles",
        row_id: userId,
      },
    ]);
  });

  it("rejects a duplicate email with 409 and creates nothing", async () => {
    const admin = adminClient();
    const countUsers = async () => {
      const { data } = await admin.auth.admin.listUsers({ perPage: 1000 });
      return (data?.users ?? []).filter((user) => user.email === email).length;
    };

    expect(await countUsers()).toBe(1);

    const response = await invoke(
      "create-user",
      {
        full_name: "Duplicate Rep",
        email,
        role: "agent",
        password: CHOSEN_PASSWORD,
      },
      fixtures.tokens.admin,
    );

    expect(response.status, response.raw).toBe(409);
    // No second auth user, and no orphan: a failed create must leave nothing.
    expect(await countUsers()).toBe(1);
  });

  it("resumes a half-created account instead of refusing the address", async () => {
    // The orphan this simulates is what a create-user call leaves behind when
    // the process dies between createUser and the profiles insert — a timeout,
    // a recycled isolate, a redeploy mid-request. The rollback in the function
    // cannot fire for that, because there is no longer anything running to fire
    // it, so the leftover is built here directly: an auth.users row with the
    // right address and deliberately no profiles row.
    const orphanEmail = "live-orphaned-rep@tapswipe.test";
    const admin = adminClient();

    const { data: orphan, error: orphanError } =
      await admin.auth.admin.createUser({
        email: orphanEmail,
        password: PASSWORD,
        email_confirm: true,
      });
    expect(orphanError, "could not stage the orphan").toBe(null);

    const orphanId = String(orphan!.user!.id);
    createdUserIds.push(orphanId);

    // The precondition, asserted rather than assumed: staging an orphan that
    // already had a profile would make the resume below pass for the wrong
    // reason.
    const { data: before } = await admin
      .from("profiles")
      .select("id")
      .eq("id", orphanId)
      .maybeSingle();
    expect(before, "the staged orphan must have no profile").toBe(null);

    const response = await invoke(
      "create-user",
      {
        full_name: "Live Orphaned Rep",
        email: orphanEmail,
        role: "agent",
        password: CHOSEN_PASSWORD,
      },
      fixtures.tokens.admin,
    );

    // 201, not 409. A 409 here is the bug: the address is taken by a row that
    // is not a usable account, and answering "already exists" leaves a login
    // that reaches /auth/error?error=no-profile with no way back — profiles has
    // no insert policy, so nothing in the app can repair it.
    expect(response.status, response.raw).toBe(201);
    expect(response.body.resumedOrphanedAuthUser).toBe(true);

    // Adopted, not replaced. A second auth.users row for the same person would
    // be its own problem: the access model depends on agent_id naming one human.
    expect(response.body.user_id).toBe(orphanId);

    const { data: profile } = await admin
      .from("profiles")
      .select("full_name, role, is_active, must_change_password, email")
      .eq("id", orphanId)
      .single();

    expect(profile).toMatchObject({
      full_name: "Live Orphaned Rep",
      role: "agent",
      is_active: true,
      must_change_password: true,
      email: orphanEmail,
    });

    // The returned password has to be live, and the point of resetting it is
    // that the interrupted attempt's password was generated in a process that
    // died before returning it — so nobody has ever seen it, and reusing it
    // would make the response a lie.
    const temporaryPassword = String(response.body.temporary_password);
    const signIn = await anonClient().auth.signInWithPassword({
      email: orphanEmail,
      password: temporaryPassword,
    });
    expect(signIn.error, "the returned password should sign in").toBe(null);

    // And the password the orphan was staged with is gone, which is what makes
    // "shown once" true for the resumed account too.
    const stale = await anonClient().auth.signInWithPassword({
      email: orphanEmail,
      password: PASSWORD,
    });
    expect(stale.error, "the pre-resume password should no longer work").not.toBe(
      null,
    );

    // A distinct verb, so the log shows that an account was finished rather
    // than made — every occurrence of this is a create that failed half-way.
    const { data: audit } = await admin
      .from("audit_log")
      .select("action")
      .eq("row_id", orphanId);
    expect(audit).toEqual([{ action: "resume_create_user" }]);
  });

  it("still refuses an address whose account is complete", async () => {
    // The other half of the pair, and the one the resume path must not swallow.
    // `email` was created complete by the first test in this block, so this has
    // to stay a 409 — otherwise "resume" would reset a working rep's password
    // for any admin who retyped an address that already belonged to someone.
    const response = await invoke(
      "create-user",
      {
        full_name: "Not A Resume",
        email,
        role: "agent",
        password: CHOSEN_PASSWORD,
      },
      fixtures.tokens.admin,
    );

    expect(response.status, response.raw).toBe(409);
    expect(String(response.body.error)).toMatch(/already exists/i);
  });

  it("validates the body before touching anything", async () => {
    const p = CHOSEN_PASSWORD;
    for (const body of [
      { full_name: "", email: "a@b.co", role: "agent", password: p },
      { full_name: "No Email", email: "not-an-email", role: "agent", password: p },
      {
        full_name: "Bad Role",
        email: "live-bad-role@tapswipe.test",
        role: "superuser",
        password: p,
      },
      {
        full_name: "Long Number",
        email: "live-long-number@tapswipe.test",
        role: "agent",
        password: p,
        agent_number: "x".repeat(33),
      },
      // The password the admin chooses is validated here as well as in the
      // form, because the form is not a boundary — these two bodies are what an
      // admin session POSTing straight at the URL can send. Five characters is
      // one short of MIN_PASSWORD_LENGTH; omitted entirely is the other half,
      // and the one that would otherwise fall through to a generated password
      // nobody asked for.
      {
        full_name: "Short Password",
        email: "live-short-password@tapswipe.test",
        role: "agent",
        password: "12345",
      },
      {
        full_name: "No Password",
        email: "live-no-password@tapswipe.test",
        role: "agent",
      },
    ]) {
      const response = await invoke("create-user", body, fixtures.tokens.admin);
      expect(response.status, response.raw).toBe(400);
    }

    // And nothing was created for either password case. A 400 that still left an
    // account behind would be the failure worth catching: the refusal has to
    // land before auth.admin.createUser, not after it.
    const { data: users } = await adminClient().auth.admin.listUsers({
      perPage: 1000,
    });
    const leftBehind = (users?.users ?? []).filter(
      (user) =>
        user.email === "live-short-password@tapswipe.test" ||
        user.email === "live-no-password@tapswipe.test",
    );
    expect(leftBehind).toEqual([]);
  });

  it("records an agent number, and refuses one already taken", async () => {
    const numbered = "live-agent-number@tapswipe.test";
    const clashing = "live-agent-number-clash@tapswipe.test";

    const created = await invoke(
      "create-user",
      {
        full_name: "Live Numbered Rep",
        email: numbered,
        role: "agent",
        password: CHOSEN_PASSWORD,
        // Deliberately not one of PERSONA_AGENT_NUMBERS. The personas now hold
        // LIVE-4471 and LIVE-9902 so the residual suite can name them in an import
        // file, and reusing one here made this test collide with the fixture — the
        // 409 fired for the right reason on the wrong row.
        agent_number: "LIVE-CU-0042",
      },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);

    const userId = String(created.body.user_id);
    createdUserIds.push(userId);

    const admin = adminClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("agent_number")
      .eq("id", userId)
      .single();
    expect(profile?.agent_number).toBe("LIVE-CU-0042");

    // The 409 must land BEFORE createUser. If it did not, the unique index would
    // catch the duplicate on the profiles insert instead — after the auth.users
    // row exists — sending a fixable mistake down the rollback path and
    // reporting it as "Could not create the profile: duplicate key value…".
    const duplicate = await invoke(
      "create-user",
      {
        full_name: "Live Clashing Rep",
        email: clashing,
        role: "agent",
        password: CHOSEN_PASSWORD,
        // Deliberately not one of PERSONA_AGENT_NUMBERS. The personas now hold
        // LIVE-4471 and LIVE-9902 so the residual suite can name them in an import
        // file, and reusing one here made this test collide with the fixture — the
        // 409 fired for the right reason on the wrong row.
        agent_number: "LIVE-CU-0042",
      },
      fixtures.tokens.admin,
    );

    expect(duplicate.status, duplicate.raw).toBe(409);
    expect(String(duplicate.body.error)).toMatch(/already assigned/i);

    // And nothing was left behind: no auth user for the rejected email at all,
    // which is what distinguishes "refused early" from "refused and rolled back".
    const { data: users } = await admin.auth.admin.listUsers({ perPage: 1000 });
    expect(
      (users?.users ?? []).some((user) => user.email === clashing),
    ).toBe(false);
  });

  it("stores null rather than '' for a blank agent number", async () => {
    // Two reps created with a blank field must not collide. They would if '' were
    // stored, because the partial unique index treats '' as an ordinary value —
    // so the second create would fail on a constraint nobody typed into.
    const ids: string[] = [];

    for (const email of [
      "live-blank-number-a@tapswipe.test",
      "live-blank-number-b@tapswipe.test",
    ]) {
      const response = await invoke(
        "create-user",
        {
          full_name: "Live Blank Number",
          email,
          role: "agent",
          password: CHOSEN_PASSWORD,
          agent_number: "   ",
        },
        fixtures.tokens.admin,
      );
      expect(response.status, response.raw).toBe(201);

      const id = String(response.body.user_id);
      ids.push(id);
      createdUserIds.push(id);
    }

    const { data } = await adminClient()
      .from("profiles")
      .select("agent_number")
      .in("id", ids);

    expect(data ?? []).toHaveLength(2);
    expect(
      (data ?? []).every((row) => row.agent_number === null),
      "a blank agent number must be stored as null",
    ).toBe(true);
  });

  // Phase 2 of the intake memo: the rep's legal name and LLC legal name,
  // optional at creation, written through set_rep_identity() as the admin.
  it("records the legal names through set_rep_identity, audited as the admin", async () => {
    const created = await invoke(
      "create-user",
      {
        full_name: "Live Identity Rep",
        email: "live-identity@tapswipe.test",
        role: "agent",
        password: CHOSEN_PASSWORD,
        legal_name: "  Live Ann Ito ",
        llc_legal_name: "Live Ito Payments LLC",
      },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);
    expect(created.body.identityWriteFailed).toBeUndefined();

    const userId = String(created.body.user_id);
    createdUserIds.push(userId);

    const admin = adminClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("legal_name, llc_legal_name")
      .eq("id", userId)
      .single();
    expect(profile).toEqual({
      legal_name: "Live Ann Ito",
      llc_legal_name: "Live Ito Payments LLC",
    });

    // The audit row is the RPC's, so its actor is the admin's auth.uid() —
    // proof the names went through set_rep_identity on the caller's client
    // rather than into the service-role insert.
    const { data: audit } = await admin
      .from("audit_log")
      .select("actor_id, action, table_name, row_id")
      .eq("row_id", userId)
      .eq("action", "set_rep_identity");
    expect(audit).toEqual([
      {
        actor_id: fixtures.userIds.admin,
        action: "set_rep_identity",
        table_name: "profiles",
        row_id: userId,
      },
    ]);
  });

  it("treats blank legal names as not given: null, and no identity audit row", async () => {
    const created = await invoke(
      "create-user",
      {
        full_name: "Live Identity Blank",
        email: "live-identity-blank@tapswipe.test",
        role: "agent",
        password: CHOSEN_PASSWORD,
        legal_name: "   ",
        llc_legal_name: "",
      },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);

    const userId = String(created.body.user_id);
    createdUserIds.push(userId);

    const admin = adminClient();
    const { data: profile } = await admin
      .from("profiles")
      .select("legal_name, llc_legal_name")
      .eq("id", userId)
      .single();
    expect(profile).toEqual({ legal_name: null, llc_legal_name: null });

    const { data: audit } = await admin
      .from("audit_log")
      .select("action")
      .eq("row_id", userId)
      .eq("action", "set_rep_identity");
    expect(audit).toEqual([]);
  });

  it("refuses an over-long or non-text legal name with 400, creating nothing", async () => {
    for (const [field, value, message] of [
      ["legal_name", "L".repeat(201), /legal_name must be 200 characters or fewer/],
      ["llc_legal_name", "C".repeat(201), /llc_legal_name must be 200 characters or fewer/],
      ["legal_name", 42, /legal_name must be text/],
    ] as const) {
      const email = `live-identity-refused-${field}@tapswipe.test`;
      const response = await invoke(
        "create-user",
        {
          full_name: "Live Identity Refused",
          email,
          role: "agent",
          password: CHOSEN_PASSWORD,
          [field]: value,
        },
        fixtures.tokens.admin,
      );
      // Registered for cleanup before asserting, so a regression that creates
      // the account anyway does not leave it behind to break the next run.
      if (response.body.user_id) createdUserIds.push(String(response.body.user_id));
      expect(response.status, response.raw).toBe(400);
      expect(String(response.body.error)).toMatch(message);

      const { data: users } = await adminClient().auth.admin.listUsers({
        perPage: 1000,
      });
      expect((users?.users ?? []).some((user) => user.email === email)).toBe(
        false,
      );
    }
  });
});

describe("admin-reset-password", () => {
  it("replaces the password and forces another change", async () => {
    const email = "live-reset-rep@tapswipe.test";

    const created = await invoke(
      "create-user",
      {
        full_name: "Live Reset Rep",
        email,
        role: "agent",
        password: CHOSEN_PASSWORD,
      },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);
    const userId = String(created.body.user_id);
    const firstPassword = String(created.body.temporary_password);
    createdUserIds.push(userId);

    // The rep sets their own, which clears the forced-change flag the way the
    // update-password form does.
    const admin = adminClient();
    await admin.auth.admin.updateUserById(userId, {
      password: "rep-chosen-password-456",
    });
    await admin
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", userId);

    const response = await invoke(
      "admin-reset-password",
      { user_id: userId },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(200);
    const newPassword = String(response.body.temporary_password);

    // A fresh password, not the one from creation and not the rep's own.
    expect(newPassword).not.toBe(firstPassword);
    expect(newPassword).not.toBe("rep-chosen-password-456");

    // The rep's chosen password no longer works — the reset genuinely replaced
    // it rather than adding an alternative.
    const withOld = await anonClient().auth.signInWithPassword({
      email,
      password: "rep-chosen-password-456",
    });
    expect(withOld.error).not.toBeNull();

    const withNew = await anonClient().auth.signInWithPassword({
      email,
      password: newPassword,
    });
    expect(withNew.error, "the new temporary password should sign in").toBe(
      null,
    );

    // And they are prompted again, so an admin-known password cannot persist.
    const { data: profile } = await admin
      .from("profiles")
      .select("must_change_password")
      .eq("id", userId)
      .single();
    expect(profile?.must_change_password).toBe(true);

    const { data: audit } = await admin
      .from("audit_log")
      .select("action")
      .eq("row_id", userId)
      .order("id", { ascending: true });
    expect((audit ?? []).map((row) => row.action)).toEqual([
      "create_user",
      "admin_reset_password",
    ]);
  });

  /**
   * Creates a rep whose own password is set and whose forced-change flag is
   * clear, so each test below can see the reset turn the flag back on.
   */
  async function repWhoChoseTheirOwn(email: string): Promise<string> {
    const created = await invoke(
      "create-user",
      { full_name: "Live Reset Rep", email, role: "agent", password: CHOSEN_PASSWORD },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);
    const userId = String(created.body.user_id);
    createdUserIds.push(userId);

    const admin = adminClient();
    await admin.auth.admin.updateUserById(userId, {
      password: "rep-chosen-password-456",
    });
    await admin
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", userId);
    return userId;
  }

  async function mustChangePassword(userId: string): Promise<unknown> {
    const { data } = await adminClient()
      .from("profiles")
      .select("must_change_password")
      .eq("id", userId)
      .single();
    return data?.must_change_password;
  }

  it("sets the password the admin typed, and forces another change", async () => {
    const email = "live-reset-typed@tapswipe.test";
    const userId = await repWhoChoseTheirOwn(email);
    const typed = "admin-typed-temp-789";

    const response = await invoke(
      "admin-reset-password",
      { user_id: userId, password: typed },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(200);
    // Echoed back unchanged, so the result screen shows what was really set.
    expect(response.body.temporary_password).toBe(typed);
    expect(response.body.user_id).toBe(userId);

    const signIn = await anonClient().auth.signInWithPassword({
      email,
      password: typed,
    });
    expect(signIn.error, "the typed password should sign in").toBe(null);

    const old = await anonClient().auth.signInWithPassword({
      email,
      password: "rep-chosen-password-456",
    });
    expect(old.error).not.toBeNull();

    expect(await mustChangePassword(userId)).toBe(true);

    // The audit row records the action and nothing about the value.
    const { data: audit } = await adminClient()
      .from("audit_log")
      .select("*")
      .eq("row_id", userId)
      .eq("action", "admin_reset_password");
    expect(audit ?? []).toHaveLength(1);
    expect(JSON.stringify(audit)).not.toContain(typed);
  });

  it("refuses a too-short password with 400 and changes nothing", async () => {
    const email = "live-reset-short@tapswipe.test";
    const userId = await repWhoChoseTheirOwn(email);
    const short = "abc12";

    const response = await invoke(
      "admin-reset-password",
      { user_id: userId, password: short },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(400);
    expect(String(response.body.error)).toMatch(/at least 6/);
    // The refusal never carries the value.
    expect(response.raw).not.toContain(short);
    expect(response.body.temporary_password).toBeUndefined();

    // The rep's own password still works and the flag was not touched.
    const still = await anonClient().auth.signInWithPassword({
      email,
      password: "rep-chosen-password-456",
    });
    expect(still.error, "a refused reset must not change the password").toBe(
      null,
    );
    expect(await mustChangePassword(userId)).toBe(false);

    const { data: audit } = await adminClient()
      .from("audit_log")
      .select("action")
      .eq("row_id", userId)
      .eq("action", "admin_reset_password");
    expect(audit ?? []).toEqual([]);
  });

  it("generates one when the password is blank, and forces another change", async () => {
    const email = "live-reset-blank@tapswipe.test";
    const userId = await repWhoChoseTheirOwn(email);

    for (const blank of ["", "   "]) {
      const response = await invoke(
        "admin-reset-password",
        { user_id: userId, password: blank },
        fixtures.tokens.admin,
      );
      expect(response.status, response.raw).toBe(200);
      const generated = String(response.body.temporary_password);
      // The generator's shape: 20 characters, no blanks.
      expect(generated).toMatch(/^[A-Za-z2-9]{20}$/);

      const signIn = await anonClient().auth.signInWithPassword({
        email,
        password: generated,
      });
      expect(signIn.error, "the generated password should sign in").toBe(null);
      expect(await mustChangePassword(userId)).toBe(true);

      // Clear it again so the next round proves the flag is set afresh.
      await adminClient()
        .from("profiles")
        .update({ must_change_password: false })
        .eq("id", userId);
    }
  });

  it("refuses an agent who sends a password, and changes nothing", async () => {
    const email = "live-reset-by-agent@tapswipe.test";
    const userId = await repWhoChoseTheirOwn(email);

    const response = await invoke(
      "admin-reset-password",
      { user_id: userId, password: "agent-tries-this-1" },
      fixtures.tokens.owner,
    );
    expect(response.status, response.raw).toBe(403);

    const typed = await anonClient().auth.signInWithPassword({
      email,
      password: "agent-tries-this-1",
    });
    expect(typed.error).not.toBeNull();
    const still = await anonClient().auth.signInWithPassword({
      email,
      password: "rep-chosen-password-456",
    });
    expect(still.error).toBe(null);
    expect(await mustChangePassword(userId)).toBe(false);
  });
});

describe("admin-change-email", () => {
  /** A rep with their own password set, so nothing here is a first login. */
  async function repWithEmail(
    email: string,
    agentNumber: string | null = null,
    role: "agent" | "admin" = "agent",
  ): Promise<string> {
    const created = await invoke(
      "create-user",
      {
        full_name: "Live Email Rep",
        email,
        role,
        password: CHOSEN_PASSWORD,
        ...(agentNumber ? { agent_number: agentNumber } : {}),
      },
      fixtures.tokens.admin,
    );
    expect(created.status, created.raw).toBe(201);
    const userId = String(created.body.user_id);
    createdUserIds.push(userId);
    await adminClient()
      .from("profiles")
      .update({ must_change_password: false })
      .eq("id", userId);
    return userId;
  }

  async function loginEmail(userId: string): Promise<string | undefined> {
    const { data } = await adminClient().auth.admin.getUserById(userId);
    return data.user?.email;
  }

  async function profileRow(userId: string) {
    const { data } = await adminClient()
      .from("profiles")
      .select("*")
      .eq("id", userId)
      .single();
    return data as Record<string, unknown>;
  }

  async function emailAudits(userId: string) {
    const { data } = await adminClient()
      .from("audit_log")
      .select("actor_id, action, table_name, row_id, detail")
      .eq("row_id", userId)
      .eq("action", "user_email_changed");
    return data ?? [];
  }

  it("moves the login and the profile copy, changes nothing else, and audits once", async () => {
    const from = "live-change-from@example.test";
    const to = "live-change-to@example.test";
    const userId = await repWithEmail(from, "LIVE-CE-1");
    const before = await profileRow(userId);

    // A session from before the change, to see what the change does to it.
    const session = anonClient();
    const signedIn = await session.auth.signInWithPassword({
      email: from,
      password: CHOSEN_PASSWORD,
    });
    expect(signedIn.error).toBe(null);
    const oldAccessToken = signedIn.data.session!.access_token;

    const response = await invoke(
      "admin-change-email",
      // Trimmed and lower-cased before it is stored.
      { user_id: userId, email: "  Live-Change-To@Example.TEST " },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(200);
    expect(response.body).toMatchObject({
      user_id: userId,
      old_email: from,
      email: to,
    });

    // Auth: the new address, confirmed, with no confirmation pending.
    const { data: authUser } = await adminClient().auth.admin.getUserById(
      userId,
    );
    expect(authUser.user?.email).toBe(to);
    expect(authUser.user?.email_confirmed_at).toBeTruthy();
    expect(
      (authUser.user as { new_email?: string | null } | null)?.new_email ?? null,
    ).toBeFalsy();

    // The profile copy moved with it, and nothing else on the row did.
    const after = await profileRow(userId);
    expect(after.email).toBe(to);
    expect({ ...after, email: before.email }).toEqual(before);

    // The same password signs in at the new address and not at the old one.
    const withNew = await anonClient().auth.signInWithPassword({
      email: to,
      password: CHOSEN_PASSWORD,
    });
    expect(withNew.error, "the new address should sign in").toBe(null);
    const withOld = await anonClient().auth.signInWithPassword({
      email: from,
      password: CHOSEN_PASSWORD,
    });
    expect(withOld.error).not.toBeNull();

    // Exactly one audit row, naming the admin and both addresses.
    const audits = await emailAudits(userId);
    expect(audits).toHaveLength(1);
    expect(audits[0]).toMatchObject({
      actor_id: fixtures.userIds.admin,
      table_name: "profiles",
      row_id: userId,
    });
    expect(JSON.parse(String(audits[0].detail))).toEqual({
      old_email: from,
      new_email: to,
    });

    // Sessions are left alone: the pre-change access token still reads, and
    // its refresh token still refreshes, now carrying the new address.
    const { data: ownRow, error: readError } = await userClient(oldAccessToken)
      .from("profiles")
      .select("id")
      .eq("id", userId)
      .maybeSingle();
    expect(readError).toBe(null);
    expect(ownRow?.id).toBe(userId);
    const refreshed = await session.auth.refreshSession({
      refresh_token: signedIn.data.session!.refresh_token,
    });
    expect(refreshed.error, "an email change revokes no session").toBe(null);
    expect(refreshed.data.user?.email).toBe(to);
  });

  it("refuses an address another account holds, with no change", async () => {
    const first = "live-change-dup-a@example.test";
    const second = "live-change-dup-b@example.test";
    const userId = await repWithEmail(first);
    await repWithEmail(second);
    const before = await profileRow(userId);

    const response = await invoke(
      "admin-change-email",
      // Different case and spacing must not slip past the check.
      { user_id: userId, email: " LIVE-CHANGE-DUP-B@example.test " },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(409);
    expect(String(response.body.error)).toMatch(/already signs in/i);

    expect(await loginEmail(userId)).toBe(first);
    expect(await profileRow(userId)).toEqual(before);
    expect(await emailAudits(userId)).toEqual([]);
  });

  it("refuses a blank, malformed or unchanged address with 400, changing nothing", async () => {
    const email = "live-change-bad@example.test";
    const userId = await repWithEmail(email);

    for (const [value, message] of [
      ["", /enter the new email/i],
      ["   ", /enter the new email/i],
      ["not-an-address", /not a valid email/i],
      ["someone@example", /not a valid email/i],
      [" LIVE-CHANGE-BAD@example.test", /already this user's email/i],
    ] as const) {
      const response = await invoke(
        "admin-change-email",
        { user_id: userId, email: value },
        fixtures.tokens.admin,
      );
      expect(response.status, `${JSON.stringify(value)}: ${response.raw}`).toBe(
        400,
      );
      expect(String(response.body.error)).toMatch(message);
    }

    expect(await loginEmail(userId)).toBe(email);
    expect(await emailAudits(userId)).toEqual([]);
  });

  it("refuses a rep, for their own address and for anyone else's", async () => {
    const email = "live-change-target@example.test";
    const userId = await repWithEmail(email);

    for (const target of [userId, fixtures.userIds.owner]) {
      const response = await invoke(
        "admin-change-email",
        { user_id: target, email: "live-change-by-rep@example.test" },
        fixtures.tokens.owner,
      );
      expect(response.status, response.raw).toBe(403);
      expect(await emailAudits(target)).toEqual([]);
    }

    expect(await loginEmail(userId)).toBe(email);
    expect(await loginEmail(fixtures.userIds.owner)).toBe(PERSONA_EMAILS.owner);
  });

  it("lets an admin change another admin's address", async () => {
    const from = "live-change-admin-a@example.test";
    const to = "live-change-admin-b@example.test";
    const userId = await repWithEmail(from, null, "admin");

    const response = await invoke(
      "admin-change-email",
      { user_id: userId, email: to },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(200);
    expect(await loginEmail(userId)).toBe(to);
    expect((await profileRow(userId)).role).toBe("admin");
    expect(await emailAudits(userId)).toHaveLength(1);
  });

  it("404s on a user that does not exist", async () => {
    const response = await invoke(
      "admin-change-email",
      {
        user_id: "00000000-0000-4000-8000-0000000000ce",
        email: "live-change-nobody@example.test",
      },
      fixtures.tokens.admin,
    );
    expect(response.status, response.raw).toBe(404);
  });
});

describe("set_user_role through PostgREST", () => {
  // The RPC's logic is covered exhaustively in tests/rls/set-user-role.test.ts.
  // What only this suite can prove is that it is reachable over the Data API with
  // a real JWT and that `authenticated` actually holds EXECUTE on it — a missing
  // grant is invisible below PostgREST.
  it("lets an admin promote and demote over HTTP", async () => {
    const { userClient } = await import("./helpers/stack");
    const asAdmin = userClient(fixtures.tokens.admin);

    const promote = await asAdmin.rpc("set_user_role", {
      target_user_id: fixtures.userIds.intruder,
      new_role: "admin",
    });
    expect(promote.error).toBeNull();

    const demote = await asAdmin.rpc("set_user_role", {
      target_user_id: fixtures.userIds.intruder,
      new_role: "agent",
    });
    expect(demote.error).toBeNull();
  });

  it("refuses an agent over HTTP", async () => {
    const { userClient } = await import("./helpers/stack");
    const asAgent = userClient(fixtures.tokens.owner);

    const { error } = await asAgent.rpc("set_user_role", {
      target_user_id: fixtures.userIds.intruder,
      new_role: "admin",
    });

    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });
});

describe("set_agent_number through PostgREST", () => {
  // Same division of labour as set_user_role above: the guards are covered
  // exhaustively in tests/rls/set-agent-number.test.ts, and what only this suite
  // can prove is that the RPC is reachable over the Data API with a real JWT and
  // that `authenticated` actually holds EXECUTE on it. A missing grant is
  // invisible below PostgREST — which is exactly how this repo once shipped with
  // no Data API grants at all.
  it("lets an admin set and clear a number over HTTP", async () => {
    const { userClient } = await import("./helpers/stack");
    const asAdmin = userClient(fixtures.tokens.admin);
    const admin = adminClient();

    const readNumber = async () => {
      const { data } = await admin
        .from("profiles")
        .select("agent_number")
        .eq("id", fixtures.userIds.intruder)
        .single();
      return data?.agent_number ?? null;
    };

    const set = await asAdmin.rpc("set_agent_number", {
      target_user_id: fixtures.userIds.intruder,
      new_agent_number: "LIVE-9902",
    });
    expect(set.error).toBeNull();
    expect(await readNumber()).toBe("LIVE-9902");

    // Blank clears, and stores null rather than '' — the same normalisation
    // create-user applies, asserted here against the RPC's own copy of it.
    const cleared = await asAdmin.rpc("set_agent_number", {
      target_user_id: fixtures.userIds.intruder,
      new_agent_number: "",
    });
    expect(cleared.error).toBeNull();
    expect(await readNumber()).toBeNull();
  });

  it("refuses an agent over HTTP", async () => {
    const { userClient } = await import("./helpers/stack");
    const asAgent = userClient(fixtures.tokens.owner);

    const { error } = await asAgent.rpc("set_agent_number", {
      target_user_id: fixtures.userIds.intruder,
      new_agent_number: "LIVE-0001",
    });

    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });
});

describe("set_territory through PostgREST", () => {
  // The guards are covered exhaustively in tests/rls/set-territory.test.ts.
  // What only this suite can prove is the layer PGlite sits below: that the RPC
  // is reachable over the Data API with a real JWT, that `authenticated` holds
  // EXECUTE on it, that `anon` does NOT, and that the function's own `raise`
  // messages survive PostgREST and arrive as something a person can read — the
  // Territory cell shows `rpcError.message` verbatim, so a generic 500 there
  // would be an unactionable error in the admin's face.
  //
  // Reads go through the service-role client rather than the admin's session,
  // so an assertion about what was written cannot be satisfied by the select
  // policy agreeing with the write.
  const readTerritory = async () => {
    const { data } = await adminClient()
      .from("profiles")
      .select("territory")
      .eq("id", fixtures.userIds.intruder)
      .single();
    return data?.territory ?? null;
  };

  it("lets an admin set, change and clear a territory over HTTP", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);

    const set = await asAdmin.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "Live Southeast",
    });
    expect(set.error, set.error?.message).toBeNull();
    expect(await readTerritory()).toBe("Live Southeast");

    const changed = await asAdmin.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "  Live Midwest  ",
    });
    expect(changed.error, changed.error?.message).toBeNull();
    // Trimmed on the way in. Asserted over the wire because the trim happens in
    // SQL and JSON carries the padding faithfully — nothing between the browser
    // and the function would have removed it.
    expect(await readTerritory()).toBe("Live Midwest");

    // Blank clears, and stores null rather than ''. The Territory cell submits
    // an empty string for this, so the normalisation has to survive a JSON
    // round trip and not just a direct SQL call.
    const cleared = await asAdmin.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "",
    });
    expect(cleared.error, cleared.error?.message).toBeNull();
    expect(await readTerritory()).toBeNull();
  });

  it("writes an audit row naming the admin who did it", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);

    const { error } = await asAdmin.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "Live Audited Region",
    });
    expect(error, error?.message).toBeNull();

    // actor_id is auth.uid() inside a `security definer` function, which is the
    // thing a service-role call cannot produce — so this also proves the RPC
    // ran as the caller's identity rather than anonymously. PGlite can set the
    // JWT claims GUC by hand; only this suite arrives with a real token.
    const { data } = await adminClient()
      .from("audit_log")
      .select("actor_id, action, table_name, row_id")
      .eq("row_id", fixtures.userIds.intruder)
      .eq("action", "set_territory");

    expect(data).toContainEqual({
      actor_id: fixtures.userIds.admin,
      action: "set_territory",
      table_name: "profiles",
      row_id: fixtures.userIds.intruder,
    });
  });

  it("refuses an agent over HTTP, with a readable message", async () => {
    const asAgent = userClient(fixtures.tokens.owner);

    const { error } = await asAgent.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "Live Stolen Region",
    });

    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });

  it("refuses a deactivated account's token", async () => {
    // A different refusal from the one above, and the one a JWT alone cannot
    // make: this token is valid and well-formed, the account is simply switched
    // off. Access tokens stay good for up to an hour after deactivation, so
    // is_admin()'s is_active half is what has to catch this on every request.
    const asDeactivated = userClient(fixtures.tokens.deactivated);

    const { error } = await asDeactivated.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "Live Ghost Region",
    });

    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });

  it("refuses an unauthenticated caller", async () => {
    // The assertion this suite exists for. Postgres grants EXECUTE to PUBLIC on
    // every new function and PUBLIC includes anon, so without the revoke line in
    // 20261002143000 this RPC would be callable with nothing but the publishable
    // key — writing `profiles` as the owner. tests/rls/grants.test.ts checks the
    // same thing in the catalog; this checks it the way an attacker would.
    const { error } = await anonClient().rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "Live Anonymous Region",
    });

    expect(error, "anon must not be able to execute set_territory").not.toBeNull();
    // Matching on /permission denied/ rather than just "an error happened" is
    // what makes this spec non-vacuous, and it is worth understanding why.
    //
    // There are two ways this call can fail, and only one of them is the
    // property being claimed. With the revoke line in place it dies at the
    // PRIVILEGE layer and the message is Postgres's. Grant anon EXECUTE and the
    // call gets in, runs the function body, and is turned away by its own
    // is_admin() guard — auth.uid() is null for anon, so is_admin() is false —
    // producing "admin only" instead. A regression therefore flips the message
    // rather than removing it, and a bare not.toBeNull() would sail straight
    // through the exact state this test exists to catch.
    expect(error?.message).toMatch(/permission denied/i);
  });

  it("leaves the column untouched after every refusal", async () => {
    // The three refusals above are only worth their assertions if nothing
    // landed. Checked once, at the end, through the service-role client.
    const { data } = await adminClient()
      .from("profiles")
      .select("territory")
      .eq("id", fixtures.userIds.intruder)
      .single();

    // The audit test set this and nothing since was allowed to change it.
    expect(data?.territory).toBe("Live Audited Region");
  });

  it("rejects an over-long territory with the function's own message", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);

    const { error } = await asAdmin.rpc("set_territory", {
      target_user_id: fixtures.userIds.intruder,
      new_territory: "T".repeat(65),
    });

    expect(error).not.toBeNull();
    // Shown verbatim by the Territory cell, so it has to read as a sentence
    // rather than as a constraint name.
    expect(error?.message).toMatch(/64 characters or fewer/i);
  });

  it("refuses a direct PATCH of profiles.territory over the Data API", async () => {
    // Why the RPC exists at all, asserted where it actually matters. The
    // hermetic suite proves `authenticated` holds SELECT and nothing else on
    // profiles; this proves PostgREST enforces that for a real admin session —
    // the one caller who might plausibly be let through, and the one whose UI
    // would otherwise be written as a plain supabase-js update.
    const asAdmin = userClient(fixtures.tokens.admin);

    const { error } = await asAdmin
      .from("profiles")
      .update({ territory: "Live Bypassed Region" })
      .eq("id", fixtures.userIds.intruder);

    expect(error, "an admin must not be able to PATCH profiles").not.toBeNull();
    expect(error?.message).toMatch(/permission denied/i);
    expect(await readTerritory()).toBe("Live Audited Region");
  });
});

describe("set_rep_identity through PostgREST", () => {
  // Guards, trimming and the CHECKs are covered in
  // tests/rls/set-rep-identity.test.ts. This proves the Data API layer: real
  // JWTs, EXECUTE for authenticated but not anon, readable raise messages (the
  // Manage Users cell shows them verbatim), and that a rep reads their own two
  // values and nobody else's.
  const readIdentity = async (id: string) => {
    const { data } = await adminClient()
      .from("profiles")
      .select("legal_name, llc_legal_name")
      .eq("id", id)
      .single();
    return data;
  };

  it("lets an admin set the pair over HTTP, trimmed, with an audit row", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);

    const { error } = await asAdmin.rpc("set_rep_identity", {
      user_id: fixtures.userIds.intruder,
      legal_name: "  Live Bo Lee ",
      llc_legal_name: "Live Lee Merchant Services LLC",
    });
    expect(error, error?.message).toBeNull();
    expect(await readIdentity(fixtures.userIds.intruder)).toEqual({
      legal_name: "Live Bo Lee",
      llc_legal_name: "Live Lee Merchant Services LLC",
    });

    const { data } = await adminClient()
      .from("audit_log")
      .select("actor_id, action, table_name, row_id")
      .eq("row_id", fixtures.userIds.intruder)
      .eq("action", "set_rep_identity");
    expect(data).toContainEqual({
      actor_id: fixtures.userIds.admin,
      action: "set_rep_identity",
      table_name: "profiles",
      row_id: fixtures.userIds.intruder,
    });
  });

  it("lets a rep read their own two values, and nobody else's", async () => {
    const asIntruder = userClient(fixtures.tokens.intruder);
    const { data: own } = await asIntruder
      .from("profiles")
      .select("id, legal_name, llc_legal_name");
    expect(own).toEqual([
      {
        id: fixtures.userIds.intruder,
        legal_name: "Live Bo Lee",
        llc_legal_name: "Live Lee Merchant Services LLC",
      },
    ]);

    const asOwner = userClient(fixtures.tokens.owner);
    const { data: other } = await asOwner
      .from("profiles")
      .select("legal_name")
      .eq("id", fixtures.userIds.intruder);
    expect(other).toEqual([]);
  });

  it("refuses a rep setting their own, with a readable message", async () => {
    const asIntruder = userClient(fixtures.tokens.intruder);
    const { error } = await asIntruder.rpc("set_rep_identity", {
      user_id: fixtures.userIds.intruder,
      legal_name: "Live Self Service",
      llc_legal_name: "Live Self LLC",
    });
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });

  it("refuses a deactivated account's token", async () => {
    const { error } = await userClient(fixtures.tokens.deactivated).rpc(
      "set_rep_identity",
      {
        user_id: fixtures.userIds.intruder,
        legal_name: "Live Ghost",
        llc_legal_name: "Live Ghost LLC",
      },
    );
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/admin only/i);
  });

  it("refuses an unauthenticated caller at the privilege layer", async () => {
    // "permission denied", not "admin only": the latter would mean anon got
    // EXECUTE and was turned away by the body's guard (see set_territory).
    const { error } = await anonClient().rpc("set_rep_identity", {
      user_id: fixtures.userIds.intruder,
      legal_name: "Live Anonymous",
      llc_legal_name: "Live Anonymous LLC",
    });
    expect(error).not.toBeNull();
    expect(error?.message).toMatch(/permission denied/i);
  });

  it("refuses a blank string and an over-long value with the function's message", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);

    const blank = await asAdmin.rpc("set_rep_identity", {
      user_id: fixtures.userIds.intruder,
      legal_name: "Live Bo Lee",
      llc_legal_name: "   ",
    });
    expect(blank.error?.message).toMatch(/LLC legal name cannot be blank/);

    const long = await asAdmin.rpc("set_rep_identity", {
      user_id: fixtures.userIds.intruder,
      legal_name: "L".repeat(201),
      llc_legal_name: "Live Lee LLC",
    });
    expect(long.error?.message).toMatch(/200 characters or fewer/);
  });

  it("refuses a direct PATCH of either column, even for an admin", async () => {
    const asAdmin = userClient(fixtures.tokens.admin);
    for (const column of ["legal_name", "llc_legal_name"]) {
      const { error } = await asAdmin
        .from("profiles")
        .update({ [column]: "Live Bypassed" })
        .eq("id", fixtures.userIds.intruder);
      expect(error, `an admin must not PATCH ${column}`).not.toBeNull();
      expect(error?.message).toMatch(/permission denied/i);
    }

    // Nothing that was refused above landed.
    expect(await readIdentity(fixtures.userIds.intruder)).toEqual({
      legal_name: "Live Bo Lee",
      llc_legal_name: "Live Lee Merchant Services LLC",
    });
  });
});
