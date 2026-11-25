import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeftIcon } from "lucide-react";

import { requireUser } from "@/lib/auth";
import { merchantOptions } from "@/lib/merchant-options";
import { PageShell } from "@/components/page-shell";
import { SupportTicketForm } from "@/components/support-ticket-form";
import { Button } from "@/components/ui/button";

async function NewTicket({ searchParams }: { searchParams: Promise<{ merchant?: string | string[] }> }) {
  const profile = await requireUser();
  const merchants = await merchantOptions();
  // ?merchant= from the merchant page. The form keeps it only if it names a
  // merchant in the caller's own (RLS-scoped) list.
  const { merchant } = await searchParams;
  const merchantId = typeof merchant === "string" && /^\d{1,9}$/.test(merchant) ? Number(merchant) : undefined;

  return <SupportTicketForm agentId={profile.id} merchants={merchants} defaultMerchantId={merchantId} />;
}

export default function NewTicketPage({
  searchParams,
}: {
  searchParams: Promise<{ merchant?: string | string[] }>;
}) {
  return (
    <PageShell width="form">
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href="/support-tickets">
          <ArrowLeftIcon size={16} />
          Back to tickets
        </Link>
      </Button>

      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <NewTicket searchParams={searchParams} />
      </Suspense>
    </PageShell>
  );
}
