/**
 * Deleting a draft pre-app or a lost lead (Part B): the RPC names and the
 * confirm dialog's wording, pure so tests/unit/record-delete.test.ts pins it.
 *
 * The rules live in delete_draft_pre_app() / delete_lost_lead()
 * (20261204131000, 20261204132000); this file only says what their preview
 * returned, in words.
 */

export type DeletableKind = "pre_app" | "lead";

export const DELETE_RPC: Record<DeletableKind, { fn: string; arg: string }> = {
  pre_app: { fn: "delete_draft_pre_app", arg: "pre_app_id_input" },
  lead: { fn: "delete_lost_lead", arg: "lead_id_input" },
};

/** What a preview (apply_input false) returns. */
export type DeletionPreview = {
  preview: true;
  id: number;
  name: string | null;
  status: string;
  notes: number;
  tasks: number;
  /** Leads only. */
  proposals?: number;
};

/** Whether the Delete action belongs on the page at all. The function decides. */
export function canOfferDelete(
  kind: DeletableKind,
  record: { status: string; agent_id: string },
  viewer: { id: string; role: string },
): boolean {
  const allowedStatus = kind === "pre_app" ? record.status === "draft" : record.status === "lost";
  return allowedStatus && (viewer.role === "admin" || record.agent_id === viewer.id);
}

const plural = (n: number, one: string, many: string) => `${n} ${n === 1 ? one : many}`;

/** The dialog's title and its exact list of what goes. */
export function deletionSummary(
  kind: DeletableKind,
  p: DeletionPreview,
): { title: string; items: string[]; note: string | null } {
  const name = p.name?.trim() || (kind === "lead" ? `Lead #${p.id}` : `Pre-app #${p.id}`);
  const counted = [
    plural(Number(p.notes), "note", "notes"),
    plural(Number(p.tasks), "task", "tasks"),
  ];
  if (kind === "pre_app") {
    return {
      title: `the draft pre-app “${name}”`,
      items: [
        `The draft pre-app “${name}” and everything entered in it: owners, terminal and business profile`,
        "Its encrypted sensitive details: owner SSNs, bank routing and account numbers, terminal password and tax ID",
        ...counted,
      ],
      note: null,
    };
  }
  return {
    title: `the lost lead “${name}”`,
    items: [
      `The lost lead “${name}”`,
      ...counted,
      plural(Number(p.proposals ?? 0), "proposal", "proposals"),
      "Its marketing-material send history",
    ],
    note: "A ghost sheet this lead was converted from is kept, and shows as not converted again.",
  };
}
