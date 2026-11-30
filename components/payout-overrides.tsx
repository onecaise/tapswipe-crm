import { formatMoney, formatText } from "@/lib/format";
import { overrideLineTags, type OverrideRecipientView } from "@/lib/overrides";
import type { PayoutRow } from "@/lib/payouts";
import { PayoutFilterRow, PayoutLineGroup } from "@/components/payout-month-ledger";
import { TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";

/**
 * One rep's override lines for a period, in two collapsed groups under their
 * merchant lines (20261102120000, memo §4.3 and A4c; the layout is
 * docs/design/payouts-month-page.md):
 *
 *   * OVERRIDES PAID: the DEBITS, an override coming out of this rep's side
 *     of one of their merchants, a negative amount (positive in a clawback
 *     month), tagged with the percent and who receives it.
 *   * OVERRIDES RECEIVED: the CREDITS this rep receives, with the merchant's
 *     name as plain text; an admin also sees the percent and who funds it.
 *
 * Each group's header is its count and subtotal (the sum of its lines'
 * rep_payout, in cents), so the figure is visible without opening it. Tags
 * replace the sentence every line used to carry (overrideLineTags; the
 * statements keep the sentence).
 *
 * The merchant name is never a link, on either side: the recipient has no
 * access to the merchant (no merchants policy was widened for overrides),
 * and a link that 404s for one of the two people reading the block is worse
 * than none. Who receives a rep's override comes from `views`
 * (my_override_recipients() for a rep, the table for an admin); a line whose
 * name could not load shows its amount without one. Renders nothing when
 * there are none.
 */
export function PayoutOverrides({
  lines,
  views,
  repName,
  isAdmin,
}: {
  lines: readonly PayoutRow[];
  views: Map<number, OverrideRecipientView>;
  repName: string;
  isAdmin: boolean;
}) {
  if (lines.length === 0) return null;

  const paid = lines.filter((line) => line.override_role === "debit");
  const received = lines.filter((line) => line.override_role !== "debit");

  return (
    <div className="flex flex-col gap-2" data-testid="payout-overrides">
      {paid.length > 0 && (
        <OverrideGroup
          label="Overrides paid"
          lines={paid}
          views={views}
          ariaLabel={`Overrides paid by ${repName}`}
          isAdmin={isAdmin}
        />
      )}
      {received.length > 0 && (
        <OverrideGroup
          label="Overrides received"
          lines={received}
          views={views}
          ariaLabel={`Overrides received by ${repName}`}
          isAdmin={isAdmin}
        />
      )}
    </div>
  );
}

function OverrideGroup({
  label,
  lines,
  views,
  ariaLabel,
  isAdmin,
}: {
  label: string;
  lines: readonly PayoutRow[];
  views: Map<number, OverrideRecipientView>;
  ariaLabel: string;
  isAdmin: boolean;
}) {
  // In cents, so 86 lines of two-decimal amounts cannot drift by a float.
  const cents = lines.reduce((sum, line) => sum + Math.round(Number(line.rep_payout ?? 0) * 100), 0);
  const subtotal = cents / 100;

  return (
    <PayoutLineGroup
      label={label}
      count={lines.length}
      subtotal={<Amount value={subtotal} />}
      lineTexts={lines.map(lineText)}
    >
      {/* Two columns, the tags wrapping under the name: a third put the
          amount behind the table's sideways scroll at 360px (measured). */}
      <div className="relative w-full overflow-x-auto">
        <table aria-label={ariaLabel} className="w-full caption-bottom text-sm">
          <TableHeader>
            <TableRow>
              <TableHead>Merchant</TableHead>
              <TableHead className="text-right">Amount</TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {lines.map((line) => {
              const view = line.override_id === null ? undefined : views.get(line.override_id);
              const tags = overrideLineTags(line, view, isAdmin);
              return (
                <PayoutFilterRow key={line.id} testId="payout-override-line" text={lineText(line)}>
                  <TableCell className="whitespace-normal py-2.5">
                    <span className="block max-w-[28ch] truncate" title={line.merchant_name ?? undefined}>
                      {formatText(line.merchant_name)}
                    </span>
                    {tags.length > 0 && (
                      <span className="mt-1 flex flex-wrap gap-1">
                        {tags.map((tag) => (
                          <span
                            key={tag}
                            className="rounded-full border px-2 py-px text-xs text-muted-foreground"
                          >
                            {tag}
                          </span>
                        ))}
                      </span>
                    )}
                  </TableCell>
                  <TableCell className="py-2.5 text-right font-medium tabular-nums">
                    <Amount value={line.rep_payout} />
                  </TableCell>
                </PayoutFilterRow>
              );
            })}
          </TableBody>
        </table>
      </div>
    </PayoutLineGroup>
  );
}

/** What the filter matches an override line by. */
function lineText(line: PayoutRow): string {
  return `${line.mid ?? ""} ${line.merchant_name ?? ""}`;
}

function Amount({ value }: { value: number | null }) {
  const negative = value !== null && value < 0;
  return <span className={negative ? "text-destructive" : undefined}>{formatMoney(value)}</span>;
}
