import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeftIcon, PrinterIcon } from "lucide-react";

import { createClient } from "@/lib/supabase/server";
import { statusIntent } from "@/lib/merchants";
import { formatText } from "@/lib/format";
import { loadProcessors } from "@/lib/processors";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { merchantTabs, rateSummary } from "@/lib/merchant-detail";
import { PageHeader } from "@/components/page-header";
import { PageShell } from "@/components/page-shell";
import { StatusBadge } from "@/components/status-badge";
import { MerchantTabs } from "@/components/merchant-tabs";
import { MerchantAdminMenu } from "@/components/merchant-admin-menu";
import { Button } from "@/components/ui/button";

/**
 * The merchant page's shell (phase 2a of docs/design/merchants-and-dashboard.md,
 * §2.1): the header every tab shares and the tab bar. Each tab is its own
 * route under this layout, so a link opens a tab, Back works, and each tab
 * loads only its own data. edit/ and print/ sit OUTSIDE the (tabs) route
 * group, so neither gets the tab bar.
 *
 * The merchant read is RLS-scoped and cached per request
 * (loadMerchantPage), so the header and the tab under it make one read, and a
 * merchant the caller cannot see is a 404 here and in the tab alike.
 */
async function MerchantHeader({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant, profile, isAdmin } = await loadMerchantPage(id);
  const supabase = await createClient();

  // Admin only: the owner's name, and the lists the Admin menu's dialogs need.
  let ownerName: string | null = null;
  let agents: { id: string; full_name: string | null }[] = [];
  let processors: { code: string }[] = [];
  if (isAdmin) {
    const [people, processorList] = await Promise.all([
      supabase.from("profiles").select("id, full_name, is_active").order("full_name"),
      loadProcessors(supabase),
    ]);
    const rows = (people.data ?? []) as { id: string; full_name: string | null; is_active: boolean }[];
    ownerName = rows.find((p) => p.id === merchant.agent_id)?.full_name ?? null;
    agents = rows.filter((p) => p.is_active).map(({ id: pid, full_name }) => ({ id: pid, full_name }));
    processors = processorList.map((p) => ({ code: p.code }));
  }

  return (
    <>
      <PageHeader
        title={merchant.dba}
        action={
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button asChild size="sm" variant="outline">
              <Link href={`/merchants/${merchant.id}/print`}>
                <PrinterIcon size={16} />
                Print
              </Link>
            </Button>
            {isAdmin && (
              <MerchantAdminMenu merchantId={merchant.id} agents={agents} processors={processors} />
            )}
          </div>
        }
      >
        <div className="mt-1 flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-muted-foreground">
          <StatusBadge intent={statusIntent(merchant.status)}>{merchant.status}</StatusBadge>
          {merchant.mid && <span>MID {merchant.mid}</span>}
          <span>{formatText(merchant.processor)}</span>
          <span data-testid="merchant-rate">
            {rateSummary(
              merchant.split_agent_pct === null ? null : Number(merchant.split_agent_pct),
              merchant.split_company_pct === null ? null : Number(merchant.split_company_pct),
            )}
          </span>
          {isAdmin && <span>Owner: {formatText(ownerName)}</span>}
        </div>
        {!isAdmin && profile && (
          <p className="mt-2 text-sm text-muted-foreground">To change this merchant, contact an admin.</p>
        )}
      </PageHeader>

      <MerchantTabs tabs={merchantTabs(merchant.id, isAdmin)} />
    </>
  );
}

export default function MerchantTabsLayout({
  children,
  params,
}: {
  children: React.ReactNode;
  params: Promise<{ id: string }>;
}) {
  return (
    <PageShell width="detail">
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href="/merchants">
          <ArrowLeftIcon size={16} />
          Back to merchants
        </Link>
      </Button>

      {/* cacheComponents: the params await and the reads sit inside Suspense. */}
      <Suspense fallback={<p className="text-sm text-muted-foreground">Loading…</p>}>
        <MerchantHeader params={params} />
      </Suspense>

      {children}
    </PageShell>
  );
}
