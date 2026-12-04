import type { LeadStatus } from "@/lib/leads";

/**
 * Each pipeline column's top border (Part C, the "Sales pipeline" card): brand
 * red at a deeper tint the further the stage has progressed, then neutral for
 * the two side stages. Tokens only.
 *
 * In components/ rather than lib/lead-board.ts on purpose: tailwind.config.ts
 * scans app/ and components/ for class names, not lib/, so these literals
 * would never be generated from there (they were not, the first time).
 */
export const STAGE_ACCENT: Record<LeadStatus, string> = {
  new: "border-t-primary/25",
  contacted: "border-t-primary/40",
  qualified: "border-t-primary/55",
  proposal_sent: "border-t-primary/75",
  application_sent: "border-t-primary",
  nurturing: "border-t-muted-foreground/40",
  lost: "border-t-border",
};
