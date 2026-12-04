import { describe, expect, it } from "vitest";

import { canOfferDelete, deletionSummary } from "@/lib/record-delete";

const REP = { id: "rep", role: "agent" };
const ADMIN = { id: "boss", role: "admin" };

describe("where Delete is offered (the function is the rule)", () => {
  it("a draft pre-app or a lost lead, to its owner or an admin", () => {
    expect(canOfferDelete("pre_app", { status: "draft", agent_id: "rep" }, REP)).toBe(true);
    expect(canOfferDelete("pre_app", { status: "draft", agent_id: "other" }, ADMIN)).toBe(true);
    expect(canOfferDelete("lead", { status: "lost", agent_id: "rep" }, REP)).toBe(true);
  });

  it("never another rep's record, and never another status", () => {
    expect(canOfferDelete("pre_app", { status: "draft", agent_id: "other" }, REP)).toBe(false);
    expect(canOfferDelete("lead", { status: "lost", agent_id: "other" }, REP)).toBe(false);
    for (const status of ["submitted", "approved", "declined"]) {
      expect(canOfferDelete("pre_app", { status, agent_id: "rep" }, ADMIN), status).toBe(false);
    }
    for (const status of ["new", "contacted", "qualified", "proposal_sent", "application_sent", "nurturing"]) {
      expect(canOfferDelete("lead", { status, agent_id: "rep" }, ADMIN), status).toBe(false);
    }
  });
});

describe("the confirm dialog says exactly what goes", () => {
  it("a draft pre-app: the record, its children, its secrets, its notes and tasks", () => {
    const s = deletionSummary("pre_app", { preview: true, id: 7, name: "Acme", status: "draft", notes: 1, tasks: 2 });
    expect(s.title).toBe("the draft pre-app “Acme”");
    expect(s.items).toEqual([
      "The draft pre-app “Acme” and everything entered in it: owners, terminal and business profile",
      "Its encrypted sensitive details: owner SSNs, bank routing and account numbers, terminal password and tax ID",
      "1 note",
      "2 tasks",
    ]);
  });

  it("a lost lead: the record, notes, tasks, proposals, sends; the ghost sheet stays", () => {
    const s = deletionSummary("lead", { preview: true, id: 9, name: null, status: "lost", notes: 0, tasks: 1, proposals: 3 });
    expect(s.title).toBe("the lost lead “Lead #9”");
    expect(s.items).toEqual(["The lost lead “Lead #9”", "0 notes", "1 task", "3 proposals", "Its marketing-material send history"]);
    expect(s.note).toMatch(/ghost sheet .* is kept/);
  });
});
