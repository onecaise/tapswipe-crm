"use client";

import { useEffect, useRef, useState } from "react";
import { XIcon } from "lucide-react";

import {
  ROLE_LABELS,
  cannotSubmitPreApps,
  type ListedUser,
} from "@/lib/manage-users";
import { formatText } from "@/lib/format";
import type { PartnerLogin, PartnerOf } from "@/lib/partner-logins";
import { AgentNumberCell } from "@/components/agent-number-cell";
import { AddPartnerDialog, type PartnerCandidate } from "@/components/partner-login-dialogs";
import { RepIdentityCell } from "@/components/rep-identity-cell";
import { SplitRateCell } from "@/components/split-rate-cell";
import { TerritoryCell } from "@/components/territory-cell";
import { UserStatus } from "@/components/user-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

/**
 * Manage Users' details panel: a drawer from the right from md up, a
 * full-screen sheet on a phone. Opened by clicking a person's row (or their
 * name, from the keyboard).
 *
 * It holds the fields that used to sit in the row with a pencil each: agent
 * number, territory, legal names and split rate. Those are the same four
 * components, with the same inline edit and the same RPCs
 * (set_agent_number, set_territory, set_rep_identity, set_rep_split), each
 * admin-only and audited in the database; only where they render changed.
 *
 * A native <dialog> opened with showModal(), the merchant bulk dialog's shape:
 * the browser traps focus, makes the page behind inert and closes it on Escape.
 * `user` is the latest copy from the list, so an edit's router.refresh() shows
 * here as soon as the page has re-read it.
 *
 * Partner logins (PARTNER_LOGIN_UI only; `partners` is null with the flag
 * off): a rep's panel lists their live partner logins and offers "Add partner
 * login…"; a partner login's panel says whose book they work and hides the
 * agent number, legal names and split rate, which a partner login never has
 * (the RPCs refuse them anyway).
 */
export function UserDetailsPanel({
  user,
  isSelf,
  onClose,
  partnerOf = null,
  partners = null,
  canHavePartners = false,
  candidates = [],
}: {
  user: ListedUser;
  isSelf: boolean;
  onClose: () => void;
  /** Set when this user is a live partner login. */
  partnerOf?: PartnerOf | null;
  /** This user's live partner logins; null when the feature is off. */
  partners?: PartnerLogin[] | null;
  /** An active agent who is not a partner login. */
  canHavePartners?: boolean;
  /** Who could be added as this user's partner login. */
  candidates?: PartnerCandidate[];
}) {
  const [adding, setAdding] = useState(false);
  const ref = useRef<HTMLDialogElement>(null);
  const onCloseRef = useRef(onClose);
  useEffect(() => {
    onCloseRef.current = onClose;
  });

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    dialog.showModal();
    const handleClose = () => onCloseRef.current();
    dialog.addEventListener("close", handleClose);
    return () => dialog.removeEventListener("close", handleClose);
  }, []);

  const titleId = `user-details-title-${user.id}`;
  const blocked = cannotSubmitPreApps(user);

  return (
    <dialog
      ref={ref}
      aria-labelledby={titleId}
      data-testid="user-details-panel"
      // A click on the backdrop lands on the <dialog> itself; one inside the
      // panel lands on its content.
      onClick={(event) => {
        if (event.target === event.currentTarget) ref.current?.close();
      }}
      className="m-0 ml-auto h-dvh max-h-none w-full max-w-none border-0 bg-card p-0 text-left text-foreground backdrop:bg-foreground/40 md:max-w-md md:border-l"
    >
      <div className="flex min-h-full flex-col">
        <header className="flex items-start gap-3 border-b p-5">
          <div className="flex min-w-0 flex-1 flex-col gap-1">
            <h2 id={titleId} className="text-lg font-semibold [overflow-wrap:anywhere]">
              {user.full_name}
              {isSelf && (
                <span className="ml-2 text-sm font-normal text-muted-foreground">
                  you
                </span>
              )}
            </h2>
            <p className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
              {formatText(user.email)}
            </p>
            <div className="mt-1 flex flex-wrap items-start gap-2">
              <Badge variant="secondary">{ROLE_LABELS[user.role]}</Badge>
              {partnerOf && (
                <Badge variant="outline" data-testid="partner-of-tag">
                  Partner of {partnerOf.principalName}
                </Badge>
              )}
              <UserStatus user={user} />
            </div>
          </div>
          <Button
            type="button"
            variant="ghost"
            size="icon"
            className="h-10 w-10 shrink-0"
            aria-label="Close details"
            onClick={() => ref.current?.close()}
          >
            <XIcon aria-hidden />
          </Button>
        </header>

        <dl className="flex flex-col gap-5 p-5 text-sm">
          {partnerOf && (
            <Field
              label="Partner login"
              hint="Works this rep's book with their own login. Remove the access from the ⋯ menu on their row."
            >
              <span>Partner of {partnerOf.principalName}</span>
            </Field>
          )}
          {partners !== null && canHavePartners && (
            <Field label="Partner logins" hint="Other people who work this rep's book with their own login.">
              {partners.length === 0 ? (
                <span className="text-muted-foreground">None</span>
              ) : (
                <ul className="flex flex-col gap-1" aria-label={`Partner logins of ${user.full_name}`}>
                  {partners.map((p) => (
                    <li key={p.delegationId}>{p.name}</li>
                  ))}
                </ul>
              )}
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10 self-start"
                onClick={() => setAdding(true)}
              >
                Add partner login…
              </Button>
            </Field>
          )}
          {!partnerOf && (
          <Field label="Agent number">
            {/* How a processor's residual report names this rep. */}
            <AgentNumberCell
              userId={user.id}
              fullName={user.full_name}
              agentNumber={user.agent_number}
            />
          </Field>
          )}
          <Field label="Territory">
            {/* A reporting label, not an access boundary. */}
            <TerritoryCell
              userId={user.id}
              fullName={user.full_name}
              territory={user.territory}
            />
          </Field>
          {!partnerOf && (
          <Field
            label="Legal names"
            hint={
              blocked
                ? "Legal name, then LLC legal name. A rep missing either can't submit pre-apps yet."
                : "Legal name, then LLC legal name, for the processor's paperwork."
            }
          >
            <RepIdentityCell
              userId={user.id}
              fullName={user.full_name}
              role={user.role}
              legalName={user.legal_name}
              llcLegalName={user.llc_legal_name}
            />
          </Field>
          )}
          {!partnerOf && (
          <Field
            label="Split rate"
            hint="The rate copied onto this rep's new pre-apps and new merchants. Each existing merchant keeps its own rate, which is what payouts use."
          >
            <SplitRateCell
              userId={user.id}
              fullName={user.full_name}
              rate={user.split_rate_pct}
            />
          </Field>
          )}
          <Field label="Created">
            <span>{user.created_label}</span>
          </Field>
        </dl>
      </div>
      {adding && (
        <AddPartnerDialog
          principalId={user.id}
          principalName={user.full_name}
          candidates={candidates}
          onClose={() => setAdding(false)}
        />
      )}
    </dialog>
  );
}

function Field({
  label,
  hint,
  children,
}: {
  label: string;
  hint?: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1.5">
      <dt className="font-medium">{label}</dt>
      <dd className="flex flex-col gap-1.5">
        {hint && <p className="text-muted-foreground">{hint}</p>}
        {children}
      </dd>
    </div>
  );
}
