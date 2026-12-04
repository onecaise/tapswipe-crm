import { cache } from "react";
import { cookies } from "next/headers";

import { requireUser, type Profile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import {
  ACCOUNT_SCOPE_COOKIE,
  accountScopeEligible,
  accountScopeFor,
  type AccountScope,
} from "@/lib/account-scope";

/**
 * The server half of lib/account-scope.ts: reads the caller's agent number and
 * the cookie, and resolves the mode for one page.
 *
 * agent_number is read here, in its own query, rather than added to
 * PROFILE_SELECT in lib/auth.ts: that select gates every sign-in, and a column
 * missing from a deployed schema there turns everyone away (the 2026-09-02
 * outage). A failure here only hides the switch, which is the safe answer --
 * the caller sees "everyone", which is what RLS gives them anyway.
 *
 * Memoised per request, like requireUser().
 */
const ownAgentNumber = cache(async function ownAgentNumber(profileId: string): Promise<string | null> {
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select("agent_number")
    .eq("id", profileId)
    .maybeSingle();
  if (error) {
    console.error(`[account-scope] agent number lookup failed: ${error.message}`);
    return null;
  }
  return (data as { agent_number: string | null } | null)?.agent_number ?? null;
});

/** Whether this profile gets the switch at all. Admins only read their number. */
export async function accountScopeEligibleFor(profile: Profile): Promise<boolean> {
  if (profile.role !== "admin") return false;
  return accountScopeEligible({ role: profile.role, agent_number: await ownAgentNumber(profile.id) });
}

/** The cookie's value as stored, or null. */
export async function accountScopeCookie(): Promise<string | null> {
  return (await cookies()).get(ACCOUNT_SCOPE_COOKIE)?.value ?? null;
}

/**
 * The scope in force for this request: pass the page's ?scope= value (or
 * undefined where the page has none). A rep always gets "everyone" and a null
 * owner without a second query.
 */
export async function getAccountScope(urlValue?: unknown): Promise<AccountScope> {
  const profile = await requireUser();
  if (profile.role !== "admin") {
    return { eligible: false, mode: "everyone", ownerId: null };
  }
  const agentNumber = await ownAgentNumber(profile.id);
  return accountScopeFor(
    { id: profile.id, role: profile.role, agent_number: agentNumber },
    urlValue,
    await accountScopeCookie(),
  );
}
