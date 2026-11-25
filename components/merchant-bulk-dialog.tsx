"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";

import { createClient } from "@/lib/supabase/client";
import { edgeFunctionErrorMessage } from "@/lib/edge-functions";
import { MERCHANT_STATUSES, type MerchantStatus } from "@/lib/merchants";
import {
  MERCHANT_BULK_LIMIT,
  MERCHANT_EXPORT_LIMIT,
  REASON_MAX,
  applyLabel,
  awaitingText,
  bulkSummary,
  bulkTitle,
  changingIds,
  effectText,
  expectedFromPreview,
  merchantExportFileName,
  parseRefusedDetail,
  processorLabel,
  reasonProblem,
  type BulkKind,
  type BulkResult,
} from "@/lib/merchant-bulk";
import { formatText } from "@/lib/format";
import { Callout } from "@/components/callout";
import { Button } from "@/components/ui/button";
import { Label } from "@/components/ui/label";
import { Textarea } from "@/components/ui/textarea";

/**
 * The one dialog behind every merchant bulk action (design §1.5.3): the list's
 * bulk bar uses it for the selection, and the merchant page's Admin menu for a
 * single merchant, so there is one rule set and one set of words.
 *
 *   status    a confirm ("Set 14 merchants to inactive?")
 *   export    a confirm, then the .xlsx from export-merchants
 *   move      choose a rep -> PREVIEW -> reason -> apply (all or nothing)
 *   processor choose a processor -> PREVIEW -> reason -> apply
 *
 * The preview and the apply are the same database function, called with
 * apply => false and then true with the preview's `expected` map, so the two
 * cannot disagree. When some merchants are refused the button becomes
 * "Continue with the N that can …", which is a NEW preview of just those ids;
 * an apply refused because something changed since the preview (PT409) shows
 * why and previews again.
 *
 * A native <dialog> opened with showModal(): the browser traps focus in it,
 * makes the page behind inert, closes it on Escape, and it needs no new
 * dependency. Focus returns to whatever opened it.
 */

export type BulkAction = "status" | "export" | BulkKind;

export type MerchantAgentChoice = { id: string; full_name: string | null };

type DbError = { message: string; code?: string; details?: string | null };

const STATUS_LABEL: Record<MerchantStatus, string> = {
  active: "active",
  inactive: "inactive",
  other: "other",
};

const plural = (n: number) => `${n} ${n === 1 ? "merchant" : "merchants"}`;

export function MerchantBulkDialog({
  action,
  count,
  resolveIds,
  agents,
  processors,
  onClose,
}: {
  action: BulkAction;
  /** How many merchants the action is for, as the opener counted them. */
  count: number;
  /** The ids to act on; called when the admin first confirms or previews. */
  resolveIds: (limit: number) => Promise<{ ids: number[] } | { error: string }>;
  agents: MerchantAgentChoice[];
  processors: { code: string }[];
  /** `changed` is true when something was written (the opener then refreshes). */
  onClose: (changed: boolean) => void;
}) {
  const router = useRouter();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const changedRef = useRef(false);

  const [target, setTarget] = useState("");
  const [status, setStatus] = useState<MerchantStatus>("inactive");
  const [ids, setIds] = useState<number[] | null>(null);
  const [preview, setPreview] = useState<BulkResult | null>(null);
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [done, setDone] = useState<string | null>(null);

  useEffect(() => {
    const dialog = dialogRef.current;
    if (!dialog) return;
    const opener = document.activeElement as HTMLElement | null;
    dialog.showModal();
    const handleClose = () => {
      opener?.focus?.();
      onClose(changedRef.current);
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
    // Opened once per mount; onClose is the opener's.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const close = () => dialogRef.current?.close();

  const finish = (message: string) => {
    changedRef.current = true;
    setDone(message);
    setPreview(null);
    router.refresh();
  };

  const kind: BulkKind | null = action === "move" || action === "processor" ? action : null;
  const limit = action === "export" ? MERCHANT_EXPORT_LIMIT : MERCHANT_BULK_LIMIT;

  const targetLabel =
    action === "move"
      ? formatText(agents.find((a) => a.id === target)?.full_name ?? null)
      : processorLabel(target === "" ? null : target);

  async function ensureIds(): Promise<number[] | null> {
    if (ids) return ids;
    const resolved = await resolveIds(limit);
    if ("error" in resolved) {
      setError(resolved.error);
      return null;
    }
    if (resolved.ids.length === 0) {
      setError("No merchants match any more.");
      return null;
    }
    setIds(resolved.ids);
    return resolved.ids;
  }

  async function runPreview(list: number[], message: string | null = null) {
    if (!kind) return;
    const supabase = createClient();
    const { data, error: rpcError } =
      kind === "move"
        ? await supabase.rpc("move_merchants", {
            merchant_ids: list, to_agent_id: target, reason: reason.trim().length >= 10 ? reason.trim() : "preview only",
          })
        : await supabase.rpc("set_merchants_processor", {
            merchant_ids: list, processor_code: target === "" ? null : target, reason: reason.trim().length >= 10 ? reason.trim() : "preview only",
          });
    if (rpcError) {
      setError((rpcError as DbError).message);
      return;
    }
    setIds(list);
    setPreview(data as BulkResult);
    setNotice(message);
  }

  async function onPreview() {
    setBusy(true);
    setError(null);
    const list = await ensureIds();
    if (list) await runPreview(list);
    setBusy(false);
  }

  async function onApply() {
    if (!kind || !preview || !ids) return;
    setError(null);
    if (preview.refused > 0) {
      // "Continue with the N that can change": a new preview of just those.
      setBusy(true);
      await runPreview(changingIds(preview));
      setBusy(false);
      return;
    }
    const problem = reasonProblem(reason);
    if (problem) {
      setError(problem);
      return;
    }
    setBusy(true);
    const supabase = createClient();
    const expected = expectedFromPreview(preview);
    const { data, error: rpcError } =
      kind === "move"
        ? await supabase.rpc("move_merchants", {
            merchant_ids: ids, to_agent_id: target, reason: reason.trim(), expected, apply: true,
          })
        : await supabase.rpc("set_merchants_processor", {
            merchant_ids: ids, processor_code: target === "" ? null : target, reason: reason.trim(), expected, apply: true,
          });
    if (rpcError) {
      const dbError = rpcError as DbError;
      if (dbError.code === "PT409") {
        const refused = parseRefusedDetail(dbError.details);
        await runPreview(
          ids,
          `Nothing was changed: ${refused.length || "some"} ${refused.length === 1 ? "merchant" : "merchants"} changed since the preview. Here is the preview again.`,
        );
      } else {
        setError(dbError.message);
      }
      setBusy(false);
      return;
    }
    const result = data as BulkResult;
    setBusy(false);
    finish(kind === "move"
      ? `Moved ${plural(result.changes)} to ${targetLabel}.`
      : `Set the processor of ${plural(result.changes)} to ${targetLabel}.`);
  }

  async function onStatus() {
    setBusy(true);
    setError(null);
    const list = await ensureIds();
    if (!list) {
      setBusy(false);
      return;
    }
    const { data, error: rpcError } = await createClient().rpc("set_merchants_status", {
      merchant_ids: list, status_input: status,
    });
    setBusy(false);
    if (rpcError) {
      setError((rpcError as DbError).message);
      return;
    }
    finish(`Set ${plural(Number(data))} to ${STATUS_LABEL[status]}.`);
  }

  async function onExport() {
    setBusy(true);
    setError(null);
    const list = await ensureIds();
    if (!list) {
      setBusy(false);
      return;
    }
    const { data, error: callError } = await createClient().functions.invoke("export-merchants", {
      body: { merchant_ids: list },
    });
    setBusy(false);
    if (callError) {
      setError(await edgeFunctionErrorMessage(callError, "Could not build the export."));
      return;
    }
    if (!(data instanceof Blob)) {
      setError("The export came back in an unexpected format and was not saved. This is a bug — please report it.");
      return;
    }
    const url = URL.createObjectURL(data);
    const anchor = document.createElement("a");
    anchor.href = url;
    anchor.download = merchantExportFileName(new Date().toISOString().slice(0, 10), list.length);
    document.body.appendChild(anchor);
    anchor.click();
    anchor.remove();
    URL.revokeObjectURL(url);
    // An export changes nothing, so the selection stays.
    setDone(`Exported ${plural(list.length)}.`);
  }

  const title =
    action === "status"
      ? `Change the status of ${plural(count)}`
      : action === "export"
        ? `Export ${plural(count)} to Excel`
        : preview
          ? bulkTitle(action, preview.entries.length, targetLabel)
          : action === "move"
            ? `Move ${plural(count)} to another rep`
            : `Change the processor of ${plural(count)}`;

  const awaiting = kind && preview ? awaitingText(kind, preview) : null;

  return (
    <dialog
      ref={dialogRef}
      aria-labelledby="merchant-bulk-title"
      className={
        // Full width on a phone, a column on a computer. backdrop: a token
        // colour, not a palette one.
        "w-full max-w-none rounded-none border bg-card p-0 text-foreground backdrop:bg-foreground/40 sm:max-w-xl sm:rounded-xl"
      }
    >
      <div className="flex max-h-[85vh] flex-col gap-4 overflow-y-auto p-5">
        <h2 id="merchant-bulk-title" className="text-lg font-semibold">
          {title}
        </h2>

        {done ? (
          <p role="status" className="text-sm">
            {done}
          </p>
        ) : (
          <>
            {action === "status" && (
              <div className="grid gap-1.5">
                <Label htmlFor="bulk-status">New status</Label>
                <select
                  id="bulk-status"
                  value={status}
                  onChange={(event) => setStatus(event.target.value as MerchantStatus)}
                  className="h-11 rounded-md border border-input bg-transparent px-3 text-sm"
                >
                  {MERCHANT_STATUSES.map((value) => (
                    <option key={value} value={value}>
                      {STATUS_LABEL[value]}
                    </option>
                  ))}
                </select>
                <p className="text-sm text-muted-foreground">
                  Set {plural(count)} to {STATUS_LABEL[status]}? Status does not change who is paid. Each change is
                  recorded in the audit log.
                </p>
              </div>
            )}

            {action === "export" && (
              <p className="text-sm text-muted-foreground">
                An Excel file of the {plural(count)}, with MIDs kept as text. The export is recorded in the audit log.
              </p>
            )}

            {kind && !preview && (
              <div className="grid gap-1.5">
                <Label htmlFor="bulk-target">{kind === "move" ? "Move to" : "Processor"}</Label>
                <select
                  id="bulk-target"
                  value={target}
                  onChange={(event) => setTarget(event.target.value)}
                  className="h-11 rounded-md border border-input bg-transparent px-3 text-sm"
                >
                  {kind === "move" ? (
                    <>
                      <option value="">Choose a rep…</option>
                      {agents.map((agent) => (
                        <option key={agent.id} value={agent.id}>
                          {formatText(agent.full_name)}
                        </option>
                      ))}
                    </>
                  ) : (
                    <>
                      <option value="">Not set</option>
                      {processors.map((processor) => (
                        <option key={processor.code} value={processor.code}>
                          {processor.code}
                        </option>
                      ))}
                    </>
                  )}
                </select>
                <p className="text-sm text-muted-foreground">
                  You will see which merchants change, and which cannot and why, before anything is saved.
                </p>
              </div>
            )}

            {kind && preview && (
              <div className="flex flex-col gap-3">
                {notice && <Callout tone="warning">{notice}</Callout>}
                <p className="text-sm font-semibold" data-testid="bulk-summary">
                  {bulkSummary(kind, preview)}
                </p>
                <ul className="flex flex-col gap-1.5 text-sm" aria-label="Preview">
                  {preview.entries.map((entry) => (
                    <li key={entry.merchant_id} className="flex gap-2">
                      <span aria-hidden className="w-4 shrink-0 text-center">
                        {entry.outcome === "changes" ? "✓" : entry.outcome === "refused" ? "✕" : "–"}
                      </span>
                      <span className="min-w-0">
                        <span className="font-medium">{formatText(entry.dba)}</span>{" "}
                        <span className="text-muted-foreground">{formatText(entry.mid)}</span>{" "}
                        <span className={entry.outcome === "refused" ? "text-destructive" : "text-muted-foreground"}>
                          {entry.outcome === "changes"
                            ? kind === "move"
                              ? `from ${formatText(entry.from_name ?? null)}`
                              : `from ${processorLabel(entry.from)}`
                            : entry.outcome === "refused"
                              ? `Refused: ${entry.message}`
                              : entry.message}
                        </span>
                      </span>
                    </li>
                  ))}
                </ul>
                {awaiting && <Callout tone="warning">⚠ {awaiting}</Callout>}

                {preview.changes > 0 && (
                  <div className="text-sm">
                    <p className="font-semibold">What this changes</p>
                    <ul className="mt-1 list-disc space-y-1 pl-5 text-muted-foreground">
                      {effectText(kind, targetLabel).map((line) => (
                        <li key={line}>{line}</li>
                      ))}
                    </ul>
                  </div>
                )}

                {preview.changes > 0 && preview.refused === 0 && (
                  <div className="grid gap-1.5">
                    <Label htmlFor="bulk-reason">Reason (required, 10–500 characters)</Label>
                    <Textarea
                      id="bulk-reason"
                      value={reason}
                      maxLength={REASON_MAX}
                      onChange={(event) => setReason(event.target.value)}
                      rows={3}
                    />
                  </div>
                )}
              </div>
            )}

            {error && (
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
            )}
          </>
        )}

        <div className="flex flex-wrap justify-end gap-2">
          <Button type="button" variant="ghost" className="min-h-11" onClick={close} disabled={busy}>
            {done ? "Close" : "Cancel"}
          </Button>
          {!done && action === "status" && (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void onStatus()}>
              {busy ? "Working…" : `Set ${plural(count)} to ${STATUS_LABEL[status]}`}
            </Button>
          )}
          {!done && action === "export" && (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void onExport()}>
              {busy ? "Building…" : "Export Excel"}
            </Button>
          )}
          {!done && kind && !preview && (
            <Button
              type="button"
              className="min-h-11"
              disabled={busy || (kind === "move" && target === "")}
              onClick={() => void onPreview()}
            >
              {busy ? "Working…" : "Preview"}
            </Button>
          )}
          {!done && kind && preview && preview.changes > 0 && (
            <Button type="button" className="min-h-11" disabled={busy} onClick={() => void onApply()}>
              {busy ? "Working…" : applyLabel(kind, preview)}
            </Button>
          )}
        </div>
      </div>
    </dialog>
  );
}
