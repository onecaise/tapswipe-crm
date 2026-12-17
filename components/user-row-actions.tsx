"use client";

import { useRouter } from "next/navigation";
import { useEffect, useRef, useState } from "react";
import {
  CheckIcon,
  CopyIcon,
  EyeIcon,
  EyeOffIcon,
  MoreHorizontalIcon,
} from "lucide-react";

import { callAdminFunction, type ResetPassword } from "@/lib/admin-users";
import type { Role } from "@/lib/auth";
import { MIN_PASSWORD_LENGTH, isAcceptablePassword } from "@/lib/passwords";
import { createClient } from "@/lib/supabase/client";
import { cn } from "@/lib/utils";
import { ChangeEmailDialog } from "@/components/change-email-dialog";
import { ConfirmDialog } from "@/components/confirm-dialog";
import { RemovePartnerDialog } from "@/components/partner-login-dialogs";
import { Button } from "@/components/ui/button";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { Input } from "@/components/ui/input";

type Dialog = "email" | "password" | "role" | "active" | "partner";

/**
 * One user's "more actions" (⋯) menu on Manage Users: change email, reset
 * password, change role, and deactivate / reactivate.
 *
 * Three of the four go through Edge Functions because they need the Auth Admin
 * API or the service-role key. The role change goes through the set_user_role
 * RPC instead: it needs neither, only a server-side admin check and an audit
 * row, which is master plan §9's Tier 2. All four are checked server-side;
 * none of the disabling here is a security boundary.
 *
 * Each item opens a dialog; nothing happens on the click alone. The role
 * change and deactivate / reactivate each confirm by name, saying what the
 * change does. Deactivate is the menu's last item, set apart and in the
 * destructive colour; nothing on the row itself is red.
 *
 * A partner login (`partner`, set only while PARTNER_LOGIN_UI is on) has no
 * role change -- set_user_role refuses to make one an admin -- and gets
 * "Remove partner access" instead (revoke_agent_delegate, with an optional
 * deactivate; components/partner-login-dialogs.tsx).
 *
 * `isSelf` disables role and active rather than hiding them, so it is obvious
 * *why* they cannot be used. Both the function and the RPC refuse a self-target
 * anyway: an admin switching off or demoting their own account loses the screen
 * they are standing on, and if they were the last one nobody could undo it.
 */
export function UserRowActions({
  userId,
  fullName,
  email,
  role,
  isActive,
  isSelf,
  partner = null,
}: {
  userId: string;
  fullName: string;
  /** The profiles copy of the sign-in address, shown in Change email. */
  email: string | null;
  role: Role;
  isActive: boolean;
  isSelf: boolean;
  /** This login's live partner access, when it is a partner login. */
  partner?: { delegationId: number; principalName: string } | null;
}) {
  const router = useRouter();
  const triggerRef = useRef<HTMLButtonElement>(null);

  const [dialog, setDialog] = useState<Dialog | null>(null);
  /**
   * The item chosen, opened once the menu has finished closing. Opening it on
   * the click itself left the closing menu's Escape listener mounted under the
   * dialog, where it swallowed the first Escape meant to close the dialog.
   */
  const chosen = useRef<Dialog | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const nextRole: Role = role === "admin" ? "agent" : "admin";

  const close = () => {
    setDialog(null);
    setError(null);
    setBusy(false);
    // The menu item that opened the dialog is gone; the ⋯ button is where the
    // keyboard was.
    requestAnimationFrame(() => triggerRef.current?.focus());
  };

  const toggleActive = async () => {
    setBusy(true);
    setError(null);

    const { error: callError } = await callAdminFunction("deactivate-user", {
      user_id: userId,
      is_active: !isActive,
    });

    setBusy(false);
    if (callError) {
      setError(callError);
      return;
    }
    close();
    router.refresh();
  };

  const changeRole = async () => {
    setBusy(true);
    setError(null);

    const supabase = createClient();
    const { error: rpcError } = await supabase.rpc("set_user_role", {
      target_user_id: userId,
      new_role: nextRole,
    });

    setBusy(false);
    // Every raise in set_user_role is written to be read by a person ("cannot
    // demote the last active admin"), so it is shown verbatim.
    if (rpcError) {
      setError(rpcError.message);
      return;
    }
    close();
    router.refresh();
  };

  return (
    // Clicks inside never reach the row, whose click opens the details panel.
    <div
      className="flex justify-end"
      onClick={(event) => event.stopPropagation()}
      onKeyDown={(event) => event.stopPropagation()}
    >
      <DropdownMenu modal={false}>
        <DropdownMenuTrigger asChild>
          <Button
            ref={triggerRef}
            type="button"
            variant="ghost"
            size="icon"
            className="h-10 w-10"
            aria-label={`Actions for ${fullName}`}
          >
            <MoreHorizontalIcon aria-hidden />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent
          align="end"
          className="w-60"
          onCloseAutoFocus={(event) => {
            if (chosen.current === null) return; // closed with nothing chosen: focus goes back to ⋯
            // The dialog takes focus instead of the trigger.
            event.preventDefault();
            setDialog(chosen.current);
            chosen.current = null;
          }}
        >
          <DropdownMenuItem
            className="min-h-10 text-sm"
            onSelect={() => {
              chosen.current = "email";
            }}
          >
            Change email
          </DropdownMenuItem>
          <DropdownMenuItem
            className="min-h-10 text-sm"
            onSelect={() => {
              chosen.current = "password";
            }}
          >
            Reset password
          </DropdownMenuItem>
          {partner === null && (
            <DropdownMenuItem
              className="min-h-10 flex-col items-start gap-0.5 text-sm"
              disabled={isSelf}
              onSelect={() => {
                chosen.current = "role";
              }}
            >
              Change role to {nextRole === "admin" ? "Admin" : "Agent"}
              {isSelf && <SelfNote />}
            </DropdownMenuItem>
          )}
          <DropdownMenuSeparator />
          {partner !== null && (
            <DropdownMenuItem
              className="min-h-10 text-sm text-destructive focus:text-destructive"
              onSelect={() => {
                chosen.current = "partner";
              }}
            >
              Remove partner access
            </DropdownMenuItem>
          )}
          <DropdownMenuItem
            className={cn(
              "min-h-10 flex-col items-start gap-0.5 text-sm",
              // Deactivating takes access away, so it reads as destructive;
              // reactivating gives it back and does not borrow the colour.
              isActive && "text-destructive focus:text-destructive",
            )}
            disabled={isSelf}
            onSelect={() => {
              chosen.current = "active";
            }}
          >
            {isActive ? "Deactivate" : "Reactivate"}
            {isSelf && <SelfNote />}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>

      {dialog === "email" && (
        <ChangeEmailDialog
          userId={userId}
          fullName={fullName}
          currentEmail={email}
          onClose={close}
        />
      )}

      {dialog === "partner" && partner !== null && (
        <RemovePartnerDialog
          userId={userId}
          fullName={fullName}
          principalName={partner.principalName}
          delegationId={partner.delegationId}
          isActive={isActive}
          onClose={close}
        />
      )}

      {dialog === "password" && (
        <ResetPasswordDialog userId={userId} fullName={fullName} onClose={close} />
      )}

      {dialog === "role" && (
        <ConfirmDialog
          testId="change-role-dialog"
          title={
            nextRole === "admin"
              ? `Make ${fullName} an admin?`
              : `Make ${fullName} an agent?`
          }
          confirmLabel={nextRole === "admin" ? "Make admin" : "Make agent"}
          onConfirm={() => void changeRole()}
          onClose={close}
          busy={busy}
          error={error}
        >
          <p>
            {nextRole === "admin"
              ? "They will see and change every record in the company, and manage users."
              : "They will see only their own records, and lose access to admin pages."}
          </p>
        </ConfirmDialog>
      )}

      {dialog === "active" && (
        <ConfirmDialog
          testId="change-active-dialog"
          title={isActive ? `Deactivate ${fullName}?` : `Reactivate ${fullName}?`}
          confirmLabel={isActive ? "Deactivate" : "Reactivate"}
          destructive={isActive}
          onConfirm={() => void toggleActive()}
          onClose={close}
          busy={busy}
          error={error}
        >
          <p>
            {isActive
              ? "They will no longer be able to sign in. Their deals and residuals are kept."
              : "They will be able to sign in again with their existing password."}
          </p>
        </ConfirmDialog>
      )}
    </div>
  );
}

function SelfNote() {
  return (
    <span className="text-xs text-muted-foreground">
      Not available on your own account
    </span>
  );
}

/**
 * Reset password: the form the row used to open in place, in a dialog. An
 * optional temporary password the admin types (blank generates one), then the
 * new temporary password shown once with Copy.
 */
function ResetPasswordDialog({
  userId,
  fullName,
  onClose,
}: {
  userId: string;
  fullName: string;
  onClose: () => void;
}) {
  const router = useRouter();
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [tempPassword, setTempPassword] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  /**
   * The temporary password the admin typed, if any. Blank means "generate
   * one": the function decides, and the result shows whichever was set. Lives
   * only as long as the dialog, so one rep's password is never left sitting in
   * another's field.
   */
  const [chosenPassword, setChosenPassword] = useState("");
  const [showChosen, setShowChosen] = useState(false);
  const chosenBlank = chosenPassword.trim() === "";
  const chosenTooShort = !chosenBlank && !isAcceptablePassword(chosenPassword);

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    const handleClose = () => onCloseRef.current();
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, []);

  const resetPassword = async () => {
    setBusy(true);
    setError(null);

    const { data, error: callError } = await callAdminFunction<ResetPassword>(
      "admin-reset-password",
      // Sent verbatim, no trim, and only when not blank: a blank field is the
      // generated-password path, the same as before this field existed.
      chosenBlank
        ? { user_id: userId }
        : { user_id: userId, password: chosenPassword },
    );

    if (callError || !data) {
      setError(callError ?? "Could not reset the password.");
    } else {
      setTempPassword(data.temporary_password);
      // The reset sets must_change_password again; the row's "Never signed
      // in" comes from it. This dialog keeps its state through the refresh.
      router.refresh();
    }
    setChosenPassword("");
    setShowChosen(false);
    setBusy(false);
  };

  const copy = async () => {
    if (!tempPassword) return;
    await navigator.clipboard.writeText(tempPassword);
    setCopied(true);
    setTimeout(() => setCopied(false), 2000);
  };

  const titleId = `reset-password-title-${userId}`;
  const inputId = `reset-password-${userId}`;
  const hintId = `reset-password-hint-${userId}`;

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid="reset-password-dialog"
      onCancel={(event) => {
        if (busy) event.preventDefault();
      }}
      className="w-full max-w-none rounded-none border bg-card p-0 text-left text-foreground backdrop:bg-foreground/40 sm:max-w-md sm:rounded-xl"
    >
      <div className="flex flex-col gap-4 whitespace-normal p-5 text-sm">
        <h2 id={titleId} className="text-lg font-semibold">
          Reset password for {fullName}
        </h2>

        {tempPassword ? (
          <>
            <div className="flex flex-col gap-1.5">
              <span className="text-muted-foreground">
                New temporary password — shown once
              </span>
              <div className="flex flex-wrap items-center gap-2">
                {/* tracking-wide so 0/O and 1/l are separable: this is a string
                    someone reads down a phone line or types by hand. */}
                <code className="rounded-lg bg-muted px-2 py-1 font-mono text-sm tracking-wide break-all">
                  {tempPassword}
                </code>
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  className="min-h-10"
                  onClick={() => void copy()}
                >
                  {copied ? <CheckIcon size={14} /> : <CopyIcon size={14} />}
                  {copied ? "Copied" : "Copy"}
                </Button>
              </div>
              <span className="text-muted-foreground">
                They must choose their own password when they next sign in.
              </span>
            </div>
            <div className="flex justify-end">
              <Button
                type="button"
                className="min-h-10"
                onClick={() => ref.current?.close()}
              >
                Done
              </Button>
            </div>
          </>
        ) : (
          <form
            className="flex flex-col gap-4"
            aria-label={`Reset password for ${fullName}`}
            onSubmit={(event) => {
              event.preventDefault();
              if (!chosenTooShort) void resetPassword();
            }}
          >
            <div className="flex flex-col gap-1.5">
              <label htmlFor={inputId} className="text-muted-foreground">
                Temporary password (optional)
              </label>
              <div className="flex items-center gap-2">
                <Input
                  id={inputId}
                  // Masked by default, revealable: the admin has to read it
                  // out, and a typo they cannot see is the whole risk.
                  type={showChosen ? "text" : "password"}
                  value={chosenPassword}
                  onChange={(event) => setChosenPassword(event.target.value)}
                  // Not the admin's own credential; nothing should save it.
                  autoComplete="off"
                  autoFocus
                  aria-describedby={hintId}
                  aria-invalid={chosenTooShort || undefined}
                  disabled={busy}
                  className="min-h-10"
                />
                <Button
                  type="button"
                  variant="ghost"
                  size="icon"
                  className="h-10 w-10 shrink-0"
                  onClick={() => setShowChosen((shown) => !shown)}
                  aria-pressed={showChosen}
                  aria-label={showChosen ? "Hide password" : "Show password"}
                >
                  {showChosen ? <EyeOffIcon /> : <EyeIcon />}
                </Button>
              </div>
              <span
                id={hintId}
                className={chosenTooShort ? "text-destructive" : "text-muted-foreground"}
              >
                At least {MIN_PASSWORD_LENGTH} characters. Leave blank to
                generate one. The rep must choose their own at first login.
              </span>
            </div>
            {error && (
              <p role="alert" className="text-destructive">
                {error}
              </p>
            )}
            <div className="flex justify-end gap-2">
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
                type="submit"
                className="min-h-10"
                disabled={busy || chosenTooShort}
              >
                {busy ? "Working…" : "Reset password"}
              </Button>
            </div>
          </form>
        )}
      </div>
    </dialog>
  );
}
