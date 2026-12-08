"use client";

import { useEffect, useId, useRef } from "react";

import { Button } from "@/components/ui/button";

/**
 * A modal confirmation that names who and what, for an action that changes an
 * account (Manage Users' role change and deactivate / reactivate).
 *
 * ConfirmPair's inline shape suited a row with room beside the control; these
 * actions now start from a menu, which closes on choosing, so the confirmation
 * needs a place of its own. A native <dialog> opened with showModal(), the
 * merchant bulk dialog's shape: the browser traps focus, makes the page behind
 * inert and closes it on Escape, with no new dependency. Focus goes back to the
 * element that was focused before it opened.
 *
 * Mounted only while open; `onClose` runs on Cancel, Escape, or the opener
 * deciding it is done. A failed action stays open with its error shown.
 */
export function ConfirmDialog({
  title,
  children,
  confirmLabel,
  onConfirm,
  onClose,
  busy,
  error,
  destructive = false,
  testId,
}: {
  title: string;
  children?: React.ReactNode;
  confirmLabel: string;
  onConfirm: () => void;
  onClose: () => void;
  busy: boolean;
  error?: string | null;
  /** Destructive red for an action that takes something away. */
  destructive?: boolean;
  testId?: string;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const titleId = useId();
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    const opener =
      document.activeElement instanceof HTMLElement ? document.activeElement : null;
    dialog.showModal();
    const handleClose = () => {
      if (opener?.isConnected) opener.focus();
      onCloseRef.current();
    };
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, []);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid={testId}
      // Escape while the action is in flight would leave its result with no
      // one to show it to.
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className="w-full max-w-none rounded-none border bg-card p-0 text-left text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl"
    >
      <div className="flex flex-col gap-4 whitespace-normal p-5 text-sm">
        <h2 id={titleId} className="text-lg font-semibold">
          {title}
        </h2>
        {children}
        {error && (
          <p role="alert" className="text-destructive">
            {error}
          </p>
        )}
        <div className="flex flex-wrap justify-end gap-2">
          <Button
            type="button"
            variant="ghost"
            className="min-h-10"
            disabled={busy}
            onClick={() => ref.current?.close()}
          >
            Cancel
          </Button>
          <Button
            type="button"
            variant={destructive ? "destructive" : "default"}
            className="min-h-10"
            disabled={busy}
            onClick={onConfirm}
          >
            {busy ? "Working…" : confirmLabel}
          </Button>
        </div>
      </div>
    </dialog>
  );
}
