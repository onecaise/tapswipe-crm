"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { Trash2Icon } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import {
  DELETE_RPC,
  deletionSummary,
  type DeletableKind,
  type DeletionPreview,
} from "@/lib/record-delete";
import { Button } from "@/components/ui/button";

/**
 * "Delete" on a draft pre-app or a lost lead (Part B).
 *
 * Two calls to the same audited definer function: first a PREVIEW
 * (apply_input false), which applies every rule -- owner or admin, draft /
 * lost only, nothing linked -- and returns exactly what would be removed,
 * counted by the database (a rep cannot see a note an admin left on their
 * record, so a browser count could understate it); then, only after the
 * person confirms that list, the delete itself. A refusal is shown in the
 * dialog instead of the button. There is no direct DELETE: since
 * 20261204130000 no client holds the grant.
 *
 * The page renders this only where it can apply; the function is the rule.
 */
export function RecordDeleteButton({
  kind,
  id,
  afterDelete,
}: {
  kind: DeletableKind;
  id: number;
  /** Where to go once it is gone: the list it lived in. */
  afterDelete: string;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [preview, setPreview] = useState<DeletionPreview | null>(null);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    const onClose = () => setOpen(false);
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, [open]);

  const start = async () => {
    setBusy(true);
    setPreview(null);
    setRefusal(null);
    const { data, error } = await createClient().rpc(DELETE_RPC[kind].fn, {
      [DELETE_RPC[kind].arg]: id,
      apply_input: false,
    });
    setBusy(false);
    if (error) setRefusal(error.message);
    else setPreview(data as DeletionPreview);
    setOpen(true);
  };

  const confirm = async () => {
    setBusy(true);
    const { error } = await createClient().rpc(DELETE_RPC[kind].fn, {
      [DELETE_RPC[kind].arg]: id,
      apply_input: true,
    });
    if (error) {
      setBusy(false);
      setPreview(null);
      setRefusal(error.message);
      return;
    }
    ref.current?.close();
    router.push(afterDelete);
    router.refresh();
  };

  const noun = kind === "pre_app" ? "pre-app" : "lead";
  const summary = preview ? deletionSummary(kind, preview) : null;

  return (
    <>
      <Button type="button" size="sm" variant="outline" disabled={busy} onClick={() => void start()}>
        <Trash2Icon size={16} />
        Delete
      </Button>

      {open && (
        <dialog
          ref={ref}
          aria-labelledby="record-delete-title"
          className="w-full max-w-none rounded-none border bg-card p-0 text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl"
          data-testid="record-delete-dialog"
        >
          <div className="flex flex-col gap-4 p-5">
            {summary ? (
              <>
                <h2 id="record-delete-title" className="text-lg font-semibold">
                  Delete {summary.title}?
                </h2>
                <div className="flex flex-col gap-2 text-sm">
                  <p>This permanently removes:</p>
                  <ul className="list-disc pl-5" data-testid="record-delete-items">
                    {summary.items.map((item) => (
                      <li key={item}>{item}</li>
                    ))}
                  </ul>
                  {summary.note && <p className="text-muted-foreground">{summary.note}</p>}
                  <p className="font-medium">It cannot be undone. The deletion is recorded in the audit log.</p>
                </div>
              </>
            ) : (
              <>
                <h2 id="record-delete-title" className="text-lg font-semibold">
                  This {noun} can&rsquo;t be deleted
                </h2>
                <p role="alert" className="text-sm text-destructive" data-testid="record-delete-refusal">
                  {refusal}
                </p>
              </>
            )}
            <div className="flex justify-end gap-2">
              <Button type="button" variant="ghost" className="min-h-11" disabled={busy} onClick={() => ref.current?.close()}>
                {summary ? "Cancel" : "Close"}
              </Button>
              {summary && (
                <Button
                  type="button"
                  variant="destructive"
                  className="min-h-11"
                  disabled={busy}
                  onClick={() => void confirm()}
                >
                  {busy ? "Deleting…" : `Delete ${noun}`}
                </Button>
              )}
            </div>
          </div>
        </dialog>
      )}
    </>
  );
}
