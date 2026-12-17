import type { ManagedUser } from "@/lib/manage-users";

/**
 * Partner logins on Manage Users (docs/design/partner-login.md, build step 1).
 *
 * A partner login is a second person working one rep's book: their own login
 * (role agent, no agent number, no records), linked to the rep (the
 * PRINCIPAL) by one live agent_delegates row. The rules live in the database
 * (add_agent_delegate / revoke_agent_delegate, admin only, audited); these are
 * only the screen's view of them, so nothing here is a security boundary.
 *
 * Behind the server-only PARTNER_LOGIN_UI flag until build step 4.
 */

/** One live agent_delegates row, as the page reads it. */
export type Delegation = {
  id: number;
  delegate_id: string;
  principal_id: string;
};

/** The add / revoke RPCs' reason rule: 10 to 500 characters after trimming. */
export const PARTNER_REASON_MIN = 10;
export const PARTNER_REASON_MAX = 500;

/** Null when the reason is acceptable, else the sentence to show. */
export function partnerReasonProblem(reason: string): string | null {
  const length = reason.trim().length;
  if (length < PARTNER_REASON_MIN || length > PARTNER_REASON_MAX) {
    return `Give a reason of ${PARTNER_REASON_MIN} to ${PARTNER_REASON_MAX} characters. It is kept in the audit log.`;
  }
  return null;
}

/** A partner row's link to its rep. */
export type PartnerOf = { delegationId: number; principalId: string; principalName: string };
/** One of a rep's partner logins. */
export type PartnerLogin = { delegationId: number; delegateId: string; name: string };

export type PartnerIndex = {
  /** Partner login id -> the rep whose book they work. */
  partnerOf: Map<string, PartnerOf>;
  /** Rep id -> their live partner logins, by name. */
  partnersOf: Map<string, PartnerLogin[]>;
};

/** Live delegations, indexed both ways, with names from the users list. */
export function indexDelegations(
  users: Pick<ManagedUser, "id" | "full_name">[],
  delegations: Delegation[],
): PartnerIndex {
  const names = new Map(users.map((u) => [u.id, u.full_name]));
  const partnerOf = new Map<string, PartnerOf>();
  const partnersOf = new Map<string, PartnerLogin[]>();
  for (const d of delegations) {
    partnerOf.set(d.delegate_id, {
      delegationId: d.id,
      principalId: d.principal_id,
      principalName: names.get(d.principal_id) ?? "another rep",
    });
    const list = partnersOf.get(d.principal_id) ?? [];
    list.push({ delegationId: d.id, delegateId: d.delegate_id, name: names.get(d.delegate_id) ?? "Unknown user" });
    partnersOf.set(d.principal_id, list);
  }
  for (const list of partnersOf.values()) list.sort((a, b) => a.name.localeCompare(b.name));
  return { partnerOf, partnersOf };
}

/** May this user have partner logins added? An active agent who is not a partner login. */
export function canHavePartners(user: ManagedUser, index: PartnerIndex): boolean {
  return user.role === "agent" && user.is_active && !index.partnerOf.has(user.id);
}

/**
 * Who could become `principal`'s partner login: an active agent with no agent
 * number, not already a partner login, not a rep with partners of their own,
 * and not the rep. The database also refuses a login that owns records, an
 * override recipient and a share party; the screen cannot see those, so the
 * RPC's sentence is shown when it refuses.
 */
export function partnerCandidates<T extends ManagedUser>(
  users: T[],
  index: PartnerIndex,
  principalId: string,
): T[] {
  return users
    .filter(
      (u) =>
        u.id !== principalId &&
        u.role === "agent" &&
        u.is_active &&
        (u.agent_number ?? "").trim() === "" &&
        !index.partnerOf.has(u.id) &&
        !index.partnersOf.has(u.id),
    )
    .sort((a, b) => a.full_name.localeCompare(b.full_name));
}
