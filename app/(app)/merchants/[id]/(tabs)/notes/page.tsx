import { Suspense } from "react";

import { loadAnnotations } from "@/lib/annotations-data";
import { loadMerchantPage } from "@/lib/merchant-detail-data";
import { NotesPanel } from "@/components/notes-panel";
import { TasksPanel } from "@/components/tasks-panel";
import { TabFallback } from "@/components/merchant-field";

/** Notes and tasks (design §2.2): the two panels, unchanged. */
async function Notes({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const { merchant, profile, isAdmin } = await loadMerchantPage(id);
  // owner_type is a literal here, never from the URL: owner_id has no foreign
  // key, so a mismatched pair is not something the database would catch.
  const { notes, tasks } = await loadAnnotations("merchant", merchant.id);
  return (
    <>
      <TasksPanel ownerType="merchant" ownerId={merchant.id} tasks={tasks} agentId={profile.id} isAdmin={isAdmin} />
      <NotesPanel ownerType="merchant" ownerId={merchant.id} notes={notes} agentId={profile.id} isAdmin={isAdmin} />
    </>
  );
}

export default function MerchantNotesPage({ params }: { params: Promise<{ id: string }> }) {
  return (
    <Suspense fallback={<TabFallback />}>
      <Notes params={params} />
    </Suspense>
  );
}
