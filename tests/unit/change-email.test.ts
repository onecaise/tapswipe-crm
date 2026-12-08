import { describe, expect, it } from "vitest";

import {
  EMAIL_CHANGE_AUDIT_ACTION,
  MAX_EMAIL_LENGTH as SHARED_MAX,
  changeUserEmail,
  resolveNewEmail as sharedResolve,
} from "../../supabase/functions/_shared/change-email";
import { MAX_EMAIL_LENGTH, resolveNewEmail } from "@/lib/emails";

/**
 * admin-change-email's rules and its two writes, with no stack.
 *
 * The validator exists twice (the dialog and the function), so both copies are
 * imported and held to the same answers. The orchestration takes its client as
 * an argument, so the branches a live stack cannot provoke on demand — the
 * profile write failing after Auth has changed, and the undo failing too — are
 * driven here with a fake. Whether a real change signs in, and that agents are
 * refused, are HTTP-and-GoTrue facts in tests/live/manage-users.test.ts.
 */

const CURRENT = "someone@example.test";

describe("resolveNewEmail", () => {
  it("refuses a blank or missing address", () => {
    for (const value of ["", "   ", "\t\n", undefined, null, 42, {}]) {
      const result = sharedResolve(value, CURRENT);
      expect(result.ok, JSON.stringify(value)).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/enter the new email/i);
    }
  });

  it("refuses a malformed address", () => {
    for (const value of [
      "no-at-sign",
      "someone@",
      "@example.test",
      "someone@example",
      "some one@example.test",
      "someone@@example.test",
      `${"a".repeat(MAX_EMAIL_LENGTH)}@example.test`,
    ]) {
      const result = sharedResolve(value, CURRENT);
      expect(result.ok, value).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/not a valid email/i);
    }
  });

  it("refuses the address the account already has, whatever its case or spacing", () => {
    for (const value of [
      CURRENT,
      "  someone@example.test  ",
      "SomeOne@Example.TEST",
    ]) {
      const result = sharedResolve(value, CURRENT);
      expect(result.ok, value).toBe(false);
      if (!result.ok) expect(result.error).toMatch(/already this user's email/i);
    }
    // And when the stored one is the odd-cased side.
    expect(sharedResolve("someone@example.test", "SOMEONE@example.test").ok).toBe(
      false,
    );
  });

  it("accepts a new address, trimmed and lower-cased", () => {
    expect(sharedResolve("  New.Person@Example.TEST ", CURRENT)).toEqual({
      ok: true,
      email: "new.person@example.test",
    });
  });

  it("checks only the format when the current address is not known yet", () => {
    expect(sharedResolve(CURRENT, null)).toEqual({ ok: true, email: CURRENT });
  });
});

describe("the dialog's copy matches the function's", () => {
  it("agrees on the length cap", () => {
    expect(MAX_EMAIL_LENGTH).toBe(SHARED_MAX);
  });

  it("agrees on every address either side would be asked about", () => {
    const values: unknown[] = [
      "",
      "  ",
      null,
      undefined,
      7,
      "no-at-sign",
      "someone@example",
      "some one@example.test",
      CURRENT,
      " SOMEONE@example.test ",
      "other@example.test",
      " Other.Person+tag@Example.Test ",
      `${"a".repeat(250)}@x.test`,
    ];
    for (const current of [CURRENT, null]) {
      for (const value of values) {
        expect(
          resolveNewEmail(value, current),
          `disagreement on ${JSON.stringify(value)} / ${current}`,
        ).toEqual(sharedResolve(value, current));
      }
    }
  });
});

// --- changeUserEmail -------------------------------------------------------

const USER_ID = "11111111-1111-4111-8111-111111111111";
const OTHER_ID = "33333333-3333-4333-8333-333333333333";
const ACTOR = "22222222-2222-4222-8222-222222222222";
const NEW = "someone-new@example.test";

type Options = {
  existing?: { id: string; email: string }[];
  listError?: boolean;
  authErrors?: unknown[];
  profileError?: boolean;
  profileRows?: number;
  auditError?: boolean;
};

/** A service-role client that records every call and fails where told to. */
function fakeAdmin(options: Options = {}) {
  const authUpdates: { id: string; attributes: Record<string, unknown> }[] = [];
  const profileUpdates: { values: Record<string, unknown>; id: string }[] = [];
  const audits: Record<string, unknown>[] = [];
  const authErrors = [...(options.authErrors ?? [])];

  const client = {
    auth: {
      admin: {
        listUsers: async () =>
          options.listError
            ? { data: null, error: { message: "list failed" } }
            : { data: { users: options.existing ?? [] }, error: null },
        updateUserById: async (
          id: string,
          attributes: Record<string, unknown>,
        ) => {
          authUpdates.push({ id, attributes });
          return { error: authErrors.shift() ?? null };
        },
      },
    },
    from: (table: string) => ({
      update: (values: Record<string, unknown>) => ({
        eq: (_column: string, id: string) => ({
          select: async () => {
            profileUpdates.push({ values, id });
            if (options.profileError) {
              return { data: null, error: { message: "profile write failed" } };
            }
            const count = options.profileRows ?? 1;
            return {
              data: Array.from({ length: count }, () => ({ id })),
              error: null,
            };
          },
        }),
      }),
      insert: async (row: Record<string, unknown>) => {
        audits.push({ table, ...row });
        return {
          error: options.auditError ? { message: "audit failed" } : null,
        };
      },
    }),
  };

  return { client, authUpdates, profileUpdates, audits };
}

async function change(options: Options = {}) {
  const fake = fakeAdmin(options);
  const result = await changeUserEmail(fake.client as never, ACTOR, {
    userId: USER_ID,
    oldEmail: CURRENT,
    newEmail: NEW,
  });
  return { ...fake, result };
}

describe("changeUserEmail", () => {
  it("changes the login, then the profile copy, then writes one audit row", async () => {
    const { result, authUpdates, profileUpdates, audits } = await change();

    expect(result).toEqual({ outcome: "changed", auditWriteFailed: false });

    // Only the address, marked confirmed: no password, role, metadata or ban,
    // and no confirmation email to wait for.
    expect(authUpdates).toEqual([
      { id: USER_ID, attributes: { email: NEW, email_confirm: true } },
    ]);
    // Only profiles.email: nothing else on the row is touched.
    expect(profileUpdates).toEqual([{ values: { email: NEW }, id: USER_ID }]);

    expect(audits).toHaveLength(1);
    expect(audits[0]).toEqual({
      table: "audit_log",
      actor_id: ACTOR,
      action: EMAIL_CHANGE_AUDIT_ACTION,
      table_name: "profiles",
      row_id: USER_ID,
      detail: JSON.stringify({ old_email: CURRENT, new_email: NEW }),
    });
    expect(EMAIL_CHANGE_AUDIT_ACTION).toBe("user_email_changed");
  });

  it("refuses an address another account holds, changing nothing", async () => {
    const { result, authUpdates, profileUpdates, audits } = await change({
      existing: [
        { id: USER_ID, email: CURRENT },
        { id: OTHER_ID, email: "Someone-New@Example.test" },
      ],
    });

    expect(result).toEqual({
      outcome: "conflict",
      message: "Another user already signs in with that email",
    });
    expect(authUpdates).toEqual([]);
    expect(profileUpdates).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("treats GoTrue's own duplicate refusal (a race) as the same conflict", async () => {
    const { result, authUpdates, profileUpdates, audits } = await change({
      authErrors: [{ status: 422, code: "email_exists", message: "taken" }],
    });

    expect(result.outcome).toBe("conflict");
    expect(authUpdates).toHaveLength(1);
    expect(profileUpdates).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("changes nothing when the duplicate check itself fails", async () => {
    const { result, authUpdates, audits } = await change({ listError: true });

    expect(result.outcome).toBe("failed");
    expect(authUpdates).toEqual([]);
    expect(audits).toEqual([]);
  });

  it("puts the login back when the profile write fails", async () => {
    const { result, authUpdates, audits } = await change({ profileError: true });

    expect(result.outcome).toBe("failed");
    if (result.outcome !== "failed") return;
    expect(result.rollbackFailed).toBeUndefined();
    expect(result.message).toMatch(/put back; nothing changed/);
    expect(authUpdates).toEqual([
      { id: USER_ID, attributes: { email: NEW, email_confirm: true } },
      { id: USER_ID, attributes: { email: CURRENT, email_confirm: true } },
    ]);
    expect(audits).toEqual([]);
  });

  it("puts the login back when the profile write matches no row", async () => {
    const { result, authUpdates, audits } = await change({ profileRows: 0 });

    expect(result.outcome).toBe("failed");
    expect(authUpdates.map((call) => call.attributes.email)).toEqual([
      NEW,
      CURRENT,
    ]);
    expect(audits).toEqual([]);
  });

  it("says plainly which copy holds what when the undo fails too", async () => {
    const { result } = await change({
      profileError: true,
      authErrors: [null, { message: "auth down" }],
    });

    expect(result.outcome).toBe("failed");
    if (result.outcome !== "failed") return;
    expect(result.rollbackFailed).toBe(true);
    expect(result.message).toContain(`signs in with ${NEW}`);
    expect(result.message).toContain(`profile still shows ${CURRENT}`);
  });

  it("reports a failed audit write without undoing the change", async () => {
    const { result, authUpdates, profileUpdates } = await change({
      auditError: true,
    });

    expect(result).toEqual({ outcome: "changed", auditWriteFailed: true });
    expect(authUpdates).toHaveLength(1);
    expect(profileUpdates).toHaveLength(1);
  });
});
