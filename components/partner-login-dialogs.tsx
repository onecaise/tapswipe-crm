"use client";

import { useRouter } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";

import { callAdminFunction } from "@/lib/admin-users";
import {
  PARTNER_REASON_MAX,
  partnerReasonProblem,
} from "@/lib/partner-logins";
import { createClient } from "@/lib/supabase/client";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Textarea } from "@/components/ui/textarea";

/**
 * The two partner-login dialogs on Manage Users (docs/design/partner-login.md,
 * build step 1, behind PARTNER_LOGIN_UI):
 *
 *   * AddPartnerDialog, from a rep's details panel: choose an existing login,
 *     type a reason, add_agent_delegate().
 *   * RemovePartnerDialog, from a partner login's ⋯ menu: a reason,
 *     revoke_agent_delegate(), and "Also deactivate this login" (on by
 *     default) through the existing deactivate-user function.
 *
 * Both RPCs are admin only and audited in the database, and refuse with a
 * sentence written to be read (this login owns records, this rep is
 * inactive, ...); that sentence is what is shown, never an error object. The
 * function's error goes through callAdminFunction (lib/edge-functions.ts).
 *
 * The ReasonField below is the same rule the RPCs apply (10 to 500
 * characters), checked here only so the button can say why it is disabled.
 */

function useModal(onClose: () => void) {
  const ref = useRef<HTMLDialogElement>(null);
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
  return ref;
}

const DIALOG_CLASS =
  "w-full max-w-none rounded-none border bg-card p-0 text-left text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl";

function ReasonField({
  id,
  value,
  onChange,
  disabled,
  touched,
}: {
  id: string;
  value: string;
  onChange: (value: string) => void;
  disabled: boolean;
  touched: boolean;
}) {
  const problem = partnerReasonProblem(value);
  const hintId = `${id}-hint`;
  return (
    <div className="flex flex-col gap-1.5">
      <label htmlFor={id} className="font-medium">
        Reason
      </label>
      <Textarea
        id={id}
        value={value}
        onChange={(event) => onChange(event.target.value)}
        maxLength={PARTNER_REASON_MAX}
        rows={3}
        disabled={disabled}
        aria-describedby={hintId}
        aria-invalid={(touched && problem !== null) || undefined}
        className="min-h-20 text-sm"
      />
      <span
        id={hintId}
        className={touched && problem ? "text-destructive" : "text-muted-foreground"}
      >
        10 to 500 characters. Kept in the audit log.
      </span>
    </div>
  );
}

export type PartnerCandidate = { id: string; full_name: string; email: string | null };

export function AddPartnerDialog({
  principalId,
  principalName,
  candidates,
  onClose,
}: {
  principalId: string;
  principalName: string;
  candidates: PartnerCandidate[];
  onClose: () => void;
}) {
  const router = useRouter();
  const ref = useModal(onClose);
  const titleId = useId();
  const selectId = useId();
  const reasonId = useId();
  const [delegateId, setDelegateId] = useState(candidates[0]?.id ?? "");
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const add = async () => {
    setTouched(true);
    if (!delegateId || partnerReasonProblem(reason)) return;
    setBusy(true);
    setError(null);
    const { error: rpcError } = await createClient().rpc("add_agent_delegate", {
      delegate_id_input: delegateId,
      principal_id_input: principalId,
      reason_input: reason,
    });
    setBusy(false);
    // Every refusal in add_agent_delegate is a sentence for a person.
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    router.refresh();
    ref.current?.close();
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid="add-partner-dialog"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className={DIALOG_CLASS}
    >
      <form
        className="flex flex-col gap-4 whitespace-normal p-5 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void add();
        }}
      >
        <h2 id={titleId} className="text-lg font-semibold">
          Add a partner login for {principalName}
        </h2>
        <p className="text-muted-foreground">
          The partner signs in with their own email and password and will work{" "}
          {principalName}&apos;s book. Create their login first with New user
          (role Agent, no agent number).
        </p>
        {candidates.length === 0 ? (
          <p role="status">
            No login can be added: it must be an active agent with no agent
            number who is not already a partner login.
          </p>
        ) : (
          <>
            <div className="flex flex-col gap-1.5">
              <label htmlFor={selectId} className="font-medium">
                Partner login
              </label>
              <select
                id={selectId}
                value={delegateId}
                onChange={(event) => setDelegateId(event.target.value)}
                disabled={busy}
                className="min-h-10 rounded-lg border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
              >
                {candidates.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.full_name}
                    {c.email ? ` (${c.email})` : ""}
                  </option>
                ))}
              </select>
            </div>
            <ReasonField
              id={reasonId}
              value={reason}
              onChange={setReason}
              disabled={busy}
              touched={touched}
            />
          </>
        )}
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
          {candidates.length > 0 && (
            <Button type="submit" className="min-h-10" disabled={busy}>
              {busy ? "Working…" : "Add partner login"}
            </Button>
          )}
        </div>
      </form>
    </dialog>
  );
}

export function RemovePartnerDialog({
  userId,
  fullName,
  principalName,
  delegationId,
  isActive,
  onClose,
}: {
  userId: string;
  fullName: string;
  principalName: string;
  delegationId: number;
  isActive: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const ref = useModal(onClose);
  const titleId = useId();
  const reasonId = useId();
  const checkboxId = useId();
  const [reason, setReason] = useState("");
  const [touched, setTouched] = useState(false);
  const [deactivate, setDeactivate] = useState(isActive);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  /** Set once the access is removed, so a retry only re-tries the deactivate. */
  const [revoked, setRevoked] = useState(false);

  const remove = async () => {
    setTouched(true);
    if (!revoked && partnerReasonProblem(reason)) return;
    setBusy(true);
    setError(null);

    if (!revoked) {
      const { error: rpcError } = await createClient().rpc("revoke_agent_delegate", {
        delegation_id_input: delegationId,
        reason_input: reason,
      });
      if (rpcError) {
        setBusy(false);
        setError(rpcError.message);
        return;
      }
      setRevoked(true);
    }

    if (deactivate) {
      const { error: callError } = await callAdminFunction("deactivate-user", {
        user_id: userId,
        is_active: false,
      });
      if (callError) {
        setBusy(false);
        setError(`Partner access was removed, but the login could not be deactivated: ${callError}`);
        router.refresh();
        return;
      }
    }

    setBusy(false);
    router.refresh();
    ref.current?.close();
  };

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid="remove-partner-dialog"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className={DIALOG_CLASS}
    >
      <form
        className="flex flex-col gap-4 whitespace-normal p-5 text-sm"
        onSubmit={(event) => {
          event.preventDefault();
          void remove();
        }}
      >
        <h2 id={titleId} className="text-lg font-semibold">
          Remove {fullName}&apos;s partner access?
        </h2>
        <p>
          {fullName} will stop working {principalName}&apos;s book at once.
          Nothing in the book changes.
        </p>
        {!revoked && (
          <ReasonField
            id={reasonId}
            value={reason}
            onChange={setReason}
            disabled={busy}
            touched={touched}
          />
        )}
        {isActive && (
          <div className="flex items-start gap-2">
            <Checkbox
              id={checkboxId}
              checked={deactivate}
              onCheckedChange={(value) => setDeactivate(value === true)}
              disabled={busy}
              className="mt-0.5"
            />
            <label htmlFor={checkboxId} className="flex flex-col gap-0.5">
              <span>Also deactivate this login</span>
              <span className="text-muted-foreground">
                Recommended. Otherwise they can still sign in, to an empty CRM.
              </span>
            </label>
          </div>
        )}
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
            {revoked ? "Close" : "Cancel"}
          </Button>
          <Button type="submit" variant="destructive" className="min-h-10" disabled={busy}>
            {busy ? "Working…" : revoked ? "Try deactivating again" : "Remove partner access"}
          </Button>
        </div>
      </form>
    </dialog>
  );
}
