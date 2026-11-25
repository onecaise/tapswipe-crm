import { Suspense } from "react";

import { createClient } from "@/lib/supabase/server";
import { formatPct } from "@/lib/format";
import { importMonths } from "@/lib/payouts";
import { overrideInForce } from "@/lib/overrides";
import { loadMySharePartners } from "@/lib/rep-shares";
import { loadMerchantPage, loadShareCard } from "@/lib/merchant-detail-data";
import { rateEffectText } from "@/lib/merchant-detail";
import { MerchantSplitCell } from "@/components/merchant-split-cell";
import { MerchantShareCard } from "@/components/merchant-share-card";
import { MerchantShareNotice } from "@/components/merchant-share-notice";
import { Field, TabFallback } from "@/components/merchant-field";

/**
 * Pricing and split (design §2.2, §2.4). An admin sets the rate here through
 * the unchanged MerchantSplitCell (set_merchant_split, the only write path),
 * with what the rate does written beside it, and manages the shared account
 * through the unchanged MerchantShareCard. A rep reads both splits and, when
 * they are a party, the share notice.
 */
async function Pricing({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant, isAdmin } = await loadMerchantPage(id);
  const rate = merchant.split_agent_pct === null ? null : Number(merchant.split_agent_pct);
  const company = merchant.split_company_pct === null ? null : Number(merchant.split_company_pct);

  if (!isAdmin) {
    const supabase = await createClient();
    const shareEntries = await loadMySharePartners(supabase, merchant.id);
    return (
      <>
        <dl className="grid gap-6 sm:grid-cols-2">
          <Field label="Agent split">{formatPct(rate)}</Field>
          <Field label="Company split">{formatPct(company)}</Field>
        </dl>
        <MerchantShareNotice entries={shareEntries} />
      </>
    );
  }

  const card = await loadShareCard(merchant);
  const live = overrideInForce(card.override.overrides, importMonths(new Date())[0]);

  return (
    <>
      <section id="split" className="flex scroll-mt-20 flex-col gap-3">
        <dl className="grid gap-6 sm:grid-cols-2">
          <Field label="Agent split">
            <MerchantSplitCell merchantId={merchant.id} dba={merchant.dba} rate={rate} />
          </Field>
          <Field label="Company split">{formatPct(company)}</Field>
        </dl>
        <ul className="list-disc space-y-1 pl-5 text-sm text-muted-foreground" data-testid="rate-effect">
          {rateEffectText(rate, live).map((line) => (
            <li key={line}>{line}</li>
          ))}
        </ul>
      </section>

      <section id="shared-account" className="scroll-mt-20">
        <MerchantShareCard {...card.share} />
      </section>
    </>
  );
}

export default function MerchantPricingPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Pricing params={params} />
    </Suspense>
  );
}
