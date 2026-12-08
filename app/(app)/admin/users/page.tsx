import Link from "next/link";
import { Suspense } from "react";
import { ArrowLeftIcon, UploadIcon, UserPlusIcon } from "lucide-react";

import { requireAdmin } from "@/lib/auth";
import { createClient } from "@/lib/supabase/server";
import { formatDate } from "@/lib/format";
import type { ListedUser, ManagedUser } from "@/lib/manage-users";
import { ManageUsersList } from "@/components/manage-users-list";
import { PageHeader } from "@/components/page-header";
import { PageShell } from "@/components/page-shell";
import { Button } from "@/components/ui/button";

async function UsersList() {
  // Application-level boundary: non-admins never render this page.
  const viewer = await requireAdmin();

  // Tier 1 read — plain supabase-js, RLS does the enforcement. This is a
  // second, independent boundary: strip requireAdmin() above and an agent
  // would still only get their own row back, because the `profiles` select
  // policy is `id = auth.uid() or is_admin()`.
  //
  // tests/rls/manage-users.test.ts pins this exact column list — change it there
  // too, or that test is asserting the safety of a query nothing runs.
  //
  // The list sorts by name in the browser, so the order here only keeps the
  // read deterministic.
  const supabase = await createClient();
  const { data, error } = await supabase
    .from("profiles")
    .select(
      "id, full_name, email, agent_number, territory, legal_name, llc_legal_name, split_rate_pct, role, is_active, must_change_password, created_at",
    )
    .order("created_at", { ascending: true });

  if (error) {
    return (
      <p className="text-sm text-destructive">
        Could not load users: {error.message}
      </p>
    );
  }

  // The date is formatted here, on the server, as the table always did, so the
  // browser renders the text it was sent rather than its own locale's.
  const users: ListedUser[] = ((data ?? []) as ManagedUser[]).map((profile) => ({
    ...profile,
    created_label: formatDate(profile.created_at),
  }));

  return <ManageUsersList users={users} viewerId={viewer.id} />;
}

export default function ManageUsersPage() {
  return (
    // Full width: the name and email column takes whatever room there is, so
    // an address is read whole rather than cut off.
    <PageShell width="full">
      <Button asChild variant="ghost" size="sm" className="self-start">
        <Link href="/dashboard">
          <ArrowLeftIcon size={16} />
          Back to dashboard
        </Link>
      </Button>

      <PageHeader
        title="Manage Users"
        subtitle="Deactivating keeps a rep's deals and residuals."
        action={
          <div className="flex items-center gap-2">
            {/* Secondary to "New user": one rep at a time is the ordinary case,
                and a bulk import is the thing you reach for when onboarding a
                book of them. */}
            <Button asChild variant="outline" size="sm" className="min-h-10 min-w-10">
              <Link href="/admin/users/import">
                <UploadIcon size={16} aria-hidden />
                {/* Icon-only on a phone, so the page title keeps its width;
                    the words stay for a screen reader. */}
                <span className="sr-only sm:not-sr-only">Import reps</span>
              </Link>
            </Button>
            <Button asChild size="sm" className="min-h-10 min-w-10">
              <Link href="/admin/users/new">
                <UserPlusIcon size={16} aria-hidden />
                <span className="sr-only sm:not-sr-only">New user</span>
              </Link>
            </Button>
          </div>
        }
      />

      {/* cacheComponents: true means dynamic fetches need a Suspense boundary. */}
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading users…</p>}
      >
        <UsersList />
      </Suspense>
    </PageShell>
  );
}
