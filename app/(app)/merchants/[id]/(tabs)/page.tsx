import Link from "next/link";
import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { formatCityState } from "@/lib/merchants";
import { formatDate, formatText } from "@/lib/format";
import { loadMySharePartners } from "@/lib/rep-shares";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { MerchantShareNotice } from "@/components/merchant-share-notice";
import { Field, TabFallback } from "@/components/merchant-field";

/**
 * Overview (design §2.2): who the merchant is and where. The rate, the shared
 * account and the overrides have their own tabs; a rep who is a party to a
 * shared account still sees its notice here (my_share_partners(), unchanged).
 */
async function Overview({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant, isAdmin } = await loadMerchantPage(id);
  const supabase = await createClient();

  let ownerName: string | null = null;
  if (isAdmin) {
    const { data } = await supabase.from("profiles").select("full_name").eq("id", merchant.agent_id).maybeSingle();
    ownerName = (data?.full_name as string | undefined) ?? null;
  }
  const shareEntries = isAdmin ? [] : await loadMySharePartners(supabase, merchant.id);

  return (
    <>
      <dl className="grid gap-6 sm:grid-cols-2 lg:grid-cols-3">
        <Field label="Legal business name">{formatText(merchant.legal_business_name)}</Field>
        <Field label="MID">{formatText(merchant.mid)}</Field>
        {/* A merchant that predates the location columns has none, and says
            so plainly; only an admin can add it, so only an admin is told to. */}
        <Field label="Location">
          {formatCityState(merchant) ?? (isAdmin ? "Not recorded — edit to add" : "Not recorded")}
        </Field>
        <Field label="Street">{formatText(merchant.street)}</Field>
        <Field label="ZIP">{formatText(merchant.zip)}</Field>
        <Field label="Processor">{formatText(merchant.processor)}</Field>
        <Field label="Date added">{formatDate(merchant.date_added)}</Field>
        {isAdmin && <Field label="Agent">{formatText(ownerName)}</Field>}
        <Field label="Last updated">{formatDate(merchant.updated_at)}</Field>
        {/* Only when this merchant was approved from one. */}
        {merchant.pre_app_id !== null && (
          <Field label="Approved from">
            <Link href={`/pre-apps/${merchant.pre_app_id}`} className="underline underline-offset-4">
              Pre-app #{merchant.pre_app_id}
            </Link>
          </Field>
        )}
      </dl>

      <MerchantShareNotice entries={shareEntries} />
    </>
  );
}

export default function MerchantOverviewPage({ params }: { params: Promise<{ id: string }> }) {
  // params is passed down unawaited: awaiting it here would put dynamic data
  // access outside the Suspense boundary, which cacheComponents rejects.
  return (
    <Suspense fallback={<TabFallback />}>
      <Overview params={params} />
    </Suspense>
  );
}
