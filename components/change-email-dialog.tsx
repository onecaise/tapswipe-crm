"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import { AtSignIcon } from "lucide-react";

import { callAdminFunction, type ChangedEmail } from "@/lib/admin-users";
import { resolveNewEmail } from "@/lib/emails";
import { formatText } from "@/lib/format";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";

/**
 * "Change email" on a Manage Users row: moves the account to a new sign-in
 * address through admin-change-email, which is the boundary (admin only, the
 * address validated again, a taken one refused).
 *
 * Two steps, always: the new address, then a confirmation naming the user and
 * both addresses. An admin's own address and another admin's go through the
 * same confirmation; nothing here is a check.
 *
 * `currentEmail` is the profiles copy the row already shows. The function reads
 * the authoritative one from Auth itself.
 */
export function ChangeEmailDialog({
  userId,
  fullName,
  currentEmail,
  disabled,
}: {
  userId: string;
  fullName: string;
  currentEmail: string | null;
  disabled: boolean;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const [open, setOpen] = useState(false);
  const [step, setStep] = useState<"edit" | "confirm" | "done">("edit");
  const [value, setValue] = useState("");
  const [touched, setTouched] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [result, setResult] = useState<ChangedEmail | null>(null);

  useEffect(() => {
    const dialog = ref.current;
    if (!open || !dialog) return;
    dialog.showModal();
    const onClose = () => setOpen(false);
    dialog.addEventListener("close", onClose);
    return () => dialog.removeEventListener("close", onClose);
  }, [open]);

  const check = resolveNewEmail(value, currentEmail);
  const titleId = `change-email-title-${userId}`;
  const inputId = `change-email-input-${userId}`;
  const hintId = `change-email-hint-${userId}`;

  const start = () => {
    setStep("edit");
    setValue("");
    setTouched(false);
    setError(null);
    setResult(null);
    setOpen(true);
  };

  const submit = async () => {
    if (!check.ok) return;
    setBusy(true);
    setError(null);
    const { data, error: callError } = await callAdminFunction<ChangedEmail>(
      "admin-change-email",
      { user_id: userId, email: check.email },
    );
    setBusy(false);
    if (callError || !data) {
      setError(callError ?? "Could not change the email.");
      return;
    }
    setResult(data);
    setStep("done");
    router.refresh();
  };

  const showFieldError = touched && !check.ok;

  return (
    <>
      <Button
        type="button"
        variant="outline"
        size="sm"
        disabled={disabled}
        onClick={start}
      >
        <AtSignIcon size={14} />
        Change email
      </Button>

      {open && (
        <dialog
          ref={ref}
          aria-labelledby={titleId}
          className="w-full max-w-none rounded-none border bg-card p-0 text-left text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl"
          data-testid="change-email-dialog"
        >
          <div className="flex flex-col gap-4 whitespace-normal p-5 text-sm">
            <h2 id={titleId} className="text-lg font-semibold">
              Change email for {fullName}
            </h2>

            {step === "edit" && (
              <form
                className="flex flex-col gap-4"
                onSubmit={(event) => {
                  event.preventDefault();
                  setTouched(true);
                  if (check.ok) setStep("confirm");
                }}
              >
                <div className="flex flex-col gap-1.5">
                  <span className="text-xs text-muted-foreground">
                    Current email
                  </span>
                  <span className="break-all" data-testid="change-email-current">
                    {formatText(currentEmail)}
                  </span>
                </div>
                <div className="flex flex-col gap-1.5">
                  <label
                    htmlFor={inputId}
                    className="text-xs text-muted-foreground"
                  >
                    New email
                  </label>
                  <Input
                    id={inputId}
                    type="email"
                    value={value}
                    onChange={(event) => setValue(event.target.value)}
                    onBlur={() => setTouched(true)}
                    autoComplete="off"
                    autoFocus
                    aria-invalid={showFieldError || undefined}
                    aria-describedby={showFieldError ? hintId : undefined}
                  />
                  {showFieldError && !check.ok && (
                    <span id={hintId} className="text-xs text-destructive">
                      {check.error}
                    </span>
                  )}
                </div>
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    onClick={() => ref.current?.close()}
                  >
                    Cancel
                  </Button>
                  <Button type="submit">Continue</Button>
                </div>
              </form>
            )}

            {step === "confirm" && check.ok && (
              <>
                <dl
                  className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1.5"
                  data-testid="change-email-summary"
                >
                  <dt className="text-muted-foreground">User</dt>
                  <dd className="break-all">{fullName}</dd>
                  <dt className="text-muted-foreground">From</dt>
                  <dd className="break-all">{formatText(currentEmail)}</dd>
                  <dt className="text-muted-foreground">To</dt>
                  <dd className="break-all font-medium">{check.email}</dd>
                </dl>
                <p className="text-muted-foreground">
                  They sign in with the new email from now on. The password is
                  unchanged.
                </p>
                {error && (
                  <p role="alert" className="text-destructive">
                    {error}
                  </p>
                )}
                <div className="flex justify-end gap-2">
                  <Button
                    type="button"
                    variant="ghost"
                    disabled={busy}
                    onClick={() => {
                      setError(null);
                      setStep("edit");
                    }}
                  >
                    Back
                  </Button>
                  <Button
                    type="button"
                    disabled={busy}
                    onClick={() => void submit()}
                  >
                    {busy ? "Working…" : "Change email"}
                  </Button>
                </div>
              </>
            )}

            {step === "done" && result && (
              <>
                <p role="status" data-testid="change-email-success">
                  {fullName} now signs in with{" "}
                  <span className="break-all font-medium">{result.email}</span>.
                </p>
                {result.auditWriteFailed && (
                  <p className="text-destructive">
                    The change was made, but the audit log entry could not be
                    written.
                  </p>
                )}
                <div className="flex justify-end">
                  <Button type="button" onClick={() => ref.current?.close()}>
                    Done
                  </Button>
                </div>
              </>
            )}
          </div>
        </dialog>
      )}
    </>
  );
}
