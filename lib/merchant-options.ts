import { createClient } from "@/lib/supabase/server";
import { fetchAllPages } from "@/lib/fetch-all";

export type MerchantOption = { id: number; dba: string };

/**
 * The merchants the caller may attach something to, for a form's dropdown.
 *
 * Server-side on purpose, so RLS does the scoping: an agent's own book,
 * everything for an admin. The resolved list is passed down as a prop, which
 * means the browser cannot widen it and the form component stays a pure form
 * with no query of its own.
 *
 * Lives here rather than in lib/support-tickets.ts because that module is
 * imported by a "use client" component, and pulling lib/supabase/server into it
 * would drag server-only code into the client bundle.
 */
export async function merchantOptions(): Promise<MerchantOption[]> {
  const supabase = await createClient();
  // Every merchant, in pages: an admin's list passes PostgREST's silent
  // 1,000-row cap, and the merchants past it would simply be missing from the
  // dropdown (docs/claude/row-cap-sweep.md). id ends the order.
  const { data } = await fetchAllPages((from, to) =>
    supabase
      .from("merchants")
      .select("id, dba")
      .order("dba")
      .order("id")
      .range(from, to),
  );
  return (data ?? []) as MerchantOption[];
}
