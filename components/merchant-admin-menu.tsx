"use client";

import Link from "next/link";
import { useState } from "react";
import { ChevronDownIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import {
  MerchantBulkDialog,
  type BulkAction,
  type MerchantAgentChoice,
} from "@/components/merchant-bulk-dialog";

/**
 * The merchant page's Admin menu (design §2.3). Rendered for admins only; the
 * functions behind it refuse anyone else.
 *
 * Status, processor and owner open the SAME dialog the merchants list's bulk
 * bar uses, with this one merchant: one rule set and one audit vocabulary
 * (move_merchants / set_merchants_processor / set_merchants_status). The rate,
 * the shared account and the overrides are links to the tabs where their
 * existing controls live, unchanged.
 */
export function MerchantAdminMenu({
  merchantId,
  agents,
  processors,
}: {
  merchantId: number;
  /** Active reps, for "Move to another rep". */
  agents: MerchantAgentChoice[];
  processors: { code: string }[];
}) {
  const [action, setAction] = useState<BulkAction | null>(null);
  const base = `/merchants/${merchantId}`;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button size="sm" className="min-h-9">
            Admin
            <ChevronDownIcon size={16} aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-56">
          <DropdownMenuItem asChild>
            <Link href={`${base}/edit`}>Edit details</Link>
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAction("status")}>Change status</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAction("processor")}>Change processor</DropdownMenuItem>
          <DropdownMenuItem onSelect={() => setAction("move")}>Move to another rep</DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem asChild>
            <Link href={`${base}/pricing#split`}>Set rate</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`${base}/pricing#shared-account`}>Shared account</Link>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link href={`${base}/overrides`}>Overrides</Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {action && (
        <MerchantBulkDialog
          action={action}
          count={1}
          resolveIds={async () => ({ ids: [merchantId] })}
          agents={agents}
          processors={processors}
          onClose={() => setAction(null)}
        />
      )}
    </>
  );
}
