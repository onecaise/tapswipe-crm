import Link from "next/link";
import { Suspense } from "react";
import { PlusIcon } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import {
  SUPPORT_TICKET_LIST_COLUMNS,
  compareByStatusThenNewest,
  supportTicketStatusIntent,
  type SupportTicketListRow,
} from "@/lib/support-tickets";
import { formatDate, formatText } from "@/lib/format";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { ListTable, type ListColumn } from "@/components/list-table";
import { StatusBadge } from "@/components/status-badge";
import { TabFallback } from "@/components/merchant-field";
import { Button } from "@/components/ui/button";

/**
 * Support tickets for this merchant (design §2.2): the caller's own tickets
 * on it, or every ticket on it for an admin -- support_tickets' own policy
 * decides, so there is no agent filter here. "New ticket for this merchant"
 * prefills the ticket form's merchant select (?merchant=), which accepts only
 * a merchant the caller can see.
 */
async function Tickets({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant } = await loadMerchantPage(id);
  const supabase = await createClient();
  // row-cap: one merchant's tickets
  const { data, error } = await supabase
    .from("support_tickets")
    .select(SUPPORT_TICKET_LIST_COLUMNS)
    .eq("merchant_id", merchant.id);
  if (error) {
    return <p className="text-sm text-destructive">Could not load tickets: {error.message}</p>;
  }
  const tickets = ((data ?? []) as SupportTicketListRow[]).sort(compareByStatusThenNewest);

  const columns: ListColumn<SupportTicketListRow>[] = [
    {
      header: "Subject",
      primary: true,
      className: "font-medium",
      cell: (t) => (
        <Link href={`/support-tickets/${t.id}`} className="underline underline-offset-4">
          {t.subject}
        </Link>
      ),
    },
    {
      header: "Status",
      cell: (t) => <StatusBadge intent={supportTicketStatusIntent(t.status)}>{t.status}</StatusBadge>,
    },
    { header: "Category", cell: (t) => formatText(t.category) },
    { header: "Priority", cell: (t) => formatText(t.priority) },
    { header: "Opened", className: "text-muted-foreground", cell: (t) => formatDate(t.created_at) },
  ];

  return (
    <section className="flex flex-col gap-3">
      <div className="flex justify-end">
        <Button asChild size="sm">
          <Link href={`/support-tickets/new?merchant=${merchant.id}`}>
            <PlusIcon size={16} />
            New ticket for this merchant
          </Link>
        </Button>
      </div>
      <ListTable
        columns={columns}
        rows={tickets}
        rowKey={(t) => t.id}
        emptyMessage="No support tickets for this merchant."
      />
    </section>
  );
}

export default function MerchantTicketsPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Tickets params={params} />
    </Suspense>
  );
}
