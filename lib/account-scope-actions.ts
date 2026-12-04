"use server";

import { cookies } from "next/headers";

import { requireUser } from "@/lib/auth";
import { accountScopeEligibleFor } from "@/lib/account-scope-server";
import {
  ACCOUNT_SCOPE_COOKIE,
  ACCOUNT_SCOPE_MAX_AGE,
  parseAccountScope,
} from "@/lib/account-scope";

/**
 * Remembers an admin's "Everyone / My accounts" choice in a cookie.
 *
 * Setting a cookie in a Server Action re-renders the current page with it, so
 * the page narrows (or widens back) without a reload. The value is re-checked
 * here rather than trusted from the button: anything but "everyone" or "mine"
 * is refused, and a caller who is not eligible (a rep, or an admin with no
 * agent number) has the cookie cleared instead. It would change nothing for
 * them anyway -- getAccountScope() ignores it -- but a preference nobody can
 * use is not worth storing.
 *
 * Not a security control: the cookie only narrows what RLS already returns.
 */
export async function setAccountScope(mode: string): Promise<{ ok: boolean }> {
  const profile = await requireUser();
  const store = await cookies();
  const parsed = parseAccountScope(mode);

  if (parsed === null || !(await accountScopeEligibleFor(profile))) {
    store.delete(ACCOUNT_SCOPE_COOKIE);
    return { ok: false };
  }

  store.set(ACCOUNT_SCOPE_COOKIE, parsed, {
    path: "/",
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.NODE_ENV === "production",
    maxAge: ACCOUNT_SCOPE_MAX_AGE,
  });
  return { ok: true };
}
