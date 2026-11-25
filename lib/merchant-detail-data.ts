import { cache } from "react";
import { notFound } from "next/navigation";

import { requireUser, type Profile } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import type { Merchant } from "@/lib/merchants";
import { loadMerchantShares, loadShareLedger } from "@/lib/rep-shares";
import { loadMerchantOverrides, loadOverrideMonths } from "@/lib/overrides";
import { importMonths } from "@/lib/payouts";
import type { MerchantShareCard, ShareRep } from "@/components/merchant-share-card";
import type { MerchantOverrideCard } from "@/components/merchant-override-card";

/**
 * Reads shared by the merchant page's tab layout and its tabs (phase 2a of
 * docs/design/merchants-and-dashboard.md, §2).
 */

/**
 * The merchant this page is about, as the caller may see it, or a 404.
 *
 * Wrapped in React's cache() so the layout's header and the tab under it make
 * one read per request. A merchant that does not exist and one owned by
 * another rep are both zero rows under RLS, and both 404: distinguishing them
 * would tell a probing rep which merchant ids exist.
 */
export const loadMerchantPage = cache(async function loadMerchantPage(
  idParam: string,
): Promise<{ merchant: Merchant; profile: Profile; isAdmin: boolean }> {
  const merchantId = Number(idParam);
  if (!Number.isInteger(merchantId) || merchantId <= 0) notFound();

  const profile = await requireUser();
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("merchants")
    .select("*")
    .eq("id", merchantId)
    .maybeSingle();
  if (error || !data) notFound();

  return { merchant: data as Merchant, profile, isAdmin: profile.role === "admin" };
});

/**
 * A tab only an admin has (Overrides, Activity): its merchant, or a 404 for
 * anyone else -- never a 403, by the print routes' rule, so the URL says
 * nothing to a rep.
 */
export async function loadAdminMerchantPage(idParam: string) {
  const page = await loadMerchantPage(idParam);
  if (!page.isAdmin) notFound();
  return page;
}

/**
 * Everything the admin's share card needs, in three reads an admin's RLS
 * admits in full: the merchant's shares, every rep (for the selects and for
 * names on old shares, deactivated reps included), and the MID's ledger lines.
 *
 * Moved verbatim from app/(app)/merchants/[id]/page.tsx (design §2.5), so the
 * Pricing tab (share props) and the Overrides tab (override props) build
 * exactly what the one page built.
 */
export async function loadShareCard(merchant: Merchant): Promise<{
  share: React.ComponentProps<typeof MerchantShareCard>;
  override: React.ComponentProps<typeof MerchantOverrideCard>;
}> {
  const supabase = await createClient();
  const [shares, overrides, repsResult, ledger] = await Promise.all([
    loadMerchantShares(supabase, merchant.id),
    loadMerchantOverrides(supabase, merchant.id),
    supabase
      .from("profiles")
      .select("id, full_name, is_active, manager_id")
      .order("full_name", { ascending: true }),
    merchant.mid
      ? loadShareLedger(supabase, merchant.mid)
      : Promise.resolve({ latestCommitted: null, months: [] }),
  ]);
  // Each override's committed months, paid and stale (20261116120000), for
  // "Change who pays".
  const overrideMonthsById = Object.fromEntries(await loadOverrideMonths(supabase, overrides));
  const people = (repsResult.data ?? []) as (ShareRep & { manager_id: string | null })[];
  const reps: ShareRep[] = people.map(({ id, full_name, is_active }) => ({ id, full_name, is_active }));
  return {
    share: {
      merchantId: merchant.id,
      mid: merchant.mid,
      shares,
      reps,
      defaultSignerId: merchant.agent_id,
      rate: merchant.split_agent_pct,
      latestCommitted: ledger.latestCommitted,
      months: ledger.months,
    },
    // Overrides (20261102120000): admin-only, the same reads. The owner's
    // manager is the default recipient (memo §0.1); the form prefills it.
    override: {
      merchantId: merchant.id,
      mid: merchant.mid,
      rate: merchant.split_agent_pct,
      ownerId: merchant.agent_id,
      defaultRecipientId: people.find((p) => p.id === merchant.agent_id)?.manager_id ?? null,
      overrides,
      reps,
      latestCommitted: ledger.latestCommitted,
      currentPeriod: importMonths(new Date())[0],
      overrideMonthsById,
    },
  };
}
