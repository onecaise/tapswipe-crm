import { Suspense } from "react";

import { loadAdminMerchantPage, loadShareCard } from "@/lib/merchant-detail-data";
import { MerchantOverrideCard } from "@/components/merchant-override-card";
import { TabFallback } from "@/components/merchant-field";

/**
 * Overrides (design §2.5): admin only -- a 404 for anyone else, never a 403.
 * Hosts MerchantOverrideCard AS IT IS, with exactly the props the one-page
 * merchant view built for it (loadShareCard, moved verbatim, including the
 * override-funding branch's overrideMonthsById).
 */
async function Overrides({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant } = await loadAdminMerchantPage(id);
  const card = await loadShareCard(merchant);
  return <MerchantOverrideCard {...card.override} />;
}

export default function MerchantOverridesPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Overrides params={params} />
    </Suspense>
  );
}
