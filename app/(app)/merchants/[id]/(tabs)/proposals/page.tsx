import { Suspense } from "react";

import { loadRecordProposals } from "@/lib/quotes-data";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { RecordProposals } from "@/components/record-proposals";
import { TabFallback } from "@/components/merchant-field";

/**
 * Proposals (design §2.2): RecordProposals, unchanged. ownerType is a LITERAL
 * here, never from the URL.
 */
async function Proposals({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant } = await loadMerchantPage(id);
  const proposals = await loadRecordProposals("merchant", merchant.id);
  return <RecordProposals ownerType="merchant" ownerId={merchant.id} proposals={proposals} />;
}

export default function MerchantProposalsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Proposals params={params} />
    </Suspense>
  );
}
