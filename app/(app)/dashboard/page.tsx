import Link from "next/link";
import { Suspense } from "react";

import { requireUser } from "@/lib/auth";
import { getAccountScope } from "@/lib/account-scope-server";
import { AccountScopeNotice } from "@/components/account-scope-notice";
import { DashboardKpis } from "@/components/dashboard-kpis";
import { parseKpiParams } from "@/lib/dashboard-kpis";
import { loadProcessors } from "@/lib/processors";
import { createClient } from "@/lib/supabase/server";
import {
  DASHBOARD_TASK_LIMIT,
  taskIndexHref,
  taskIndexLabel,
  taskIsOverdue,
  type Task,
  type WithAuthor,
  type WithOwner,
} from "@/lib/annotations";
import { loadMyTaskDigest } from "@/lib/annotations-data";
import { dashboardCountArgs, type DashboardCounts } from "@/lib/dashboard";
import { parseBoardParams, type BoardParams } from "@/lib/lead-board";
import { MISSING_LOCATION_FILTER } from "@/lib/merchants";
import { formatDate } from "@/lib/format";
import { LeadBoard } from "@/components/lead-board";
import { PageHeader } from "@/components/page-header";
import { PageShell } from "@/components/page-shell";
import { Callout } from "@/components/callout";
import { CityAccountsSearch } from "@/components/city-accounts-search";
import { StatCard } from "@/components/stat-card";
import { Badge } from "@/components/ui/badge";

type DashboardSearchParams = {
  rep?: string | string[];
  stage?: string | string[];
  /** "Everyone / My accounts" (lib/account-scope.ts); overrides the cookie. */
  scope?: string | string[];
  /** The KPI filter row (lib/dashboard-kpis.ts). */
  period?: string | string[];
  from?: string | string[];
  to?: string | string[];
  compare?: string | string[];
  processor?: string | string[];
};

/**
 * The compact strip of five figures and the lead board under it (phase 3a of
 * docs/design/merchants-and-dashboard.md, §3.1-3.3). The filter bar is gone;
 * an admin's one filter is the board's rep, which the strip follows too.
 *
 * One dashboard_counts() RPC for the strip, security INVOKER, so the caller's
 * own RLS scopes every figure: an agent gets the size of their own book, an
 * admin the company's or one rep's. The rep argument is ANDed with the policy
 * rather than standing in for it, which is why a rep can never be sent one
 * (parseBoardParams drops ?rep= for a rep) and why it would give them zeros
 * if they were.
 *
 * The strip reads as a funnel, left to right -- ghost sheet, lead, pre-app,
 * merchant -- which is why "Unconverted leads" excludes leads that already
 * have a pre-app. The board's columns are the other view of the same leads:
 * by the stage a rep set, not by the records that prove a win.
 */
async function DashboardOverview({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  const profile = await requireUser();
  const isAdmin = profile.role === "admin";
  const raw = await searchParams;
  const params: BoardParams = parseBoardParams(raw, isAdmin);
  // "My accounts": an admin's own book. A narrowing on top of RLS, the same
  // argument ?rep= already is; the rep picker gives way to it while it is on.
  const scope = await getAccountScope(raw.scope);
  const rep = scope.ownerId ?? params.rep;

  // The KPI row's options: processors for everyone, the Agent list for an
  // admin in Everyone mode (the same ?rep= the board's Rep filter writes).
  const supabase = await createClient();
  const [processors, people] = await Promise.all([
    loadProcessors(supabase),
    isAdmin && scope.ownerId === null
      ? supabase.from("profiles").select("id, full_name").eq("is_active", true).order("full_name")
      : Promise.resolve({ data: null }),
  ]);
  const kpiParams = parseKpiParams(raw, processors.map((p) => p.code));
  const agents = people.data
    ? (people.data as { id: string; full_name: string }[]).map((p) => ({ value: p.id, label: p.full_name }))
    : null;

  // Siblings, so React renders them concurrently: the board's eight reads no
  // longer wait for dashboard_counts() to come back first. Still one Suspense
  // boundary, so the strip and the board appear together as before.
  return (
    <div className="flex flex-col gap-6">
      <AccountScopeNotice scope={scope} what="the merchants, leads and figures" />
      {/* The pipeline first, the KPI section under it: the board's drag
          specs (kept exactly as built) drag at a 1280x720 viewport with no
          scroll, so the board has to start above that fold. See
          docs/claude/features-decisions.md, Part C. */}
      <LeadBoard params={params} isAdmin={isAdmin} ownerId={scope.ownerId} />
      <DashboardKpis
        params={kpiParams}
        agent={rep}
        agents={agents}
        processors={processors.map((p) => ({ value: p.code, label: p.label }))}
        stage={params.stage}
        today={new Date().toISOString().slice(0, 10)}
      />
      <DashboardStripData rep={rep} />
    </div>
  );
}

async function DashboardStripData({ rep }: { rep: BoardParams["rep"] }) {
  const supabase = await createClient();
  const { data, error } = await supabase
    .rpc("dashboard_counts", dashboardCountArgs(rep))
    .maybeSingle();

  return <DashboardStrip counts={data as DashboardCounts | null} error={error?.message ?? null} />;
}

function DashboardStrip({
  counts,
  error,
}: {
  counts: DashboardCounts | null;
  error: string | null;
}) {
  if (error || !counts) {
    return (
      <p className="text-sm text-destructive">
        Could not load your counts{error ? `: ${error}` : "."}
      </p>
    );
  }

  const show = (key: keyof DashboardCounts) => {
    const raw = counts[key];
    return raw === null || raw === undefined ? "—" : Number(raw);
  };

  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5" data-testid="dashboard-strip">
      <StatCard compact label="Ghost sheets" value={show("ghost_sheets_total")} />
      {/* "Unconverted": leads with no pre-app yet, whatever their stage. */}
      <StatCard compact label="Unconverted leads" value={show("active_leads")} />
      <StatCard compact label="Pre-apps" value={show("pre_apps_total")} />
      <StatCard compact label="Active merchants" value={show("active_merchants")} />
      {/* The one red figure: open tickets are work someone still has to do. */}
      <StatCard compact label="Open tickets" value={show("open_tickets")} accent />
    </div>
  );
}

/**
 * The signed-in user's own overdue and upcoming tasks.
 *
 * This is the login-surfaced half of the follow-up story. The lead page
 * reconciles one record's tasks against its `next_followup_date`
 * (components/followup-reconcile.tsx); this answers the question that brought
 * the rep here at all — what is late, and what is due this week — without
 * making them open a record to find out.
 *
 * **An admin sees their OWN tasks here, not the company's.** RLS would hand an
 * admin every task in the database, so loadMyTaskDigest narrows explicitly by
 * agent_id. That is a deliberate narrowing rather than a policy copied into
 * application code — see TaskIndexScope. A company-wide view is a different
 * feature with a different shape, and growing into it by accident would turn
 * a digest nobody can act on into the first thing on every admin's screen.
 *
 * Read-only on purpose: completing a task is a write, and it has two homes
 * already (the per-record panel and /tasks). A third copy of that control is a
 * third place for the optimistic-update bug to live, for a saving no one asked
 * for — the links below land on the row that owns it.
 */
async function DashboardTasks() {
  const profile = await requireUser();
  const { rows, truncated, error } = await loadMyTaskDigest(profile.id);

  if (error) {
    return (
      <p className="text-sm text-destructive">
        Could not load your tasks: {error}
      </p>
    );
  }

  const overdue = rows.filter(taskIsOverdue);
  // Not `!taskIsOverdue`: every row here is open and dated (the digest's query
  // excludes a null due_date), so the complement is exactly "due today through
  // the end of the window".
  const upcoming = rows.filter((task) => !taskIsOverdue(task));

  return (
    <section className="flex flex-col gap-4">
      <div className="flex flex-wrap items-baseline justify-between gap-2">
        <div className="flex flex-col gap-0.5">
          <h2 className="font-semibold text-lg">Your tasks</h2>
          {/* Said on the page, because the filter bar sits directly above and
              an admin who has just narrowed the overview to one rep would
              otherwise read this list as that rep's. It is always the
              signed-in user's own: DashboardTasks never touches searchParams,
              and loadMyTaskDigest takes profile.id and nothing else. Admins
              only: a rep has no rep filter, so there is nothing to confuse. */}
          {profile.role === "admin" ? (
            <p className="text-xs text-muted-foreground" data-testid="tasks-own-work">
              Only your own tasks.
            </p>
          ) : null}
        </div>
        {/* Both the word and the URL come from TASK_INDEX_FILTER_OPTIONS, so
            this page and /tasks cannot come to call the same filter two
            different things. */}
        <Link
          href={taskIndexHref("open")}
          className="text-sm underline underline-offset-4"
        >
          All {taskIndexLabel("open").toLowerCase()} tasks
        </Link>
      </div>

      {rows.length === 0 ? (
        <p className="text-sm text-muted-foreground">
          Nothing overdue, and nothing due in the next 7 days.
        </p>
      ) : (
        <div className="flex flex-col gap-4">
          <TaskGroup
            heading={taskIndexLabel("overdue")}
            href={taskIndexHref("overdue")}
            tasks={overdue}
            overdue
          />
          <TaskGroup
            heading="Due in the next 7 days"
            tasks={upcoming}
          />
        </div>
      )}

      {truncated && (
        <p className="text-sm text-muted-foreground">
          Showing your {DASHBOARD_TASK_LIMIT} soonest. The rest are on{" "}
          <Link
            href={taskIndexHref("open")}
            className="underline underline-offset-4"
          >
            Tasks
          </Link>
          .
        </p>
      )}
    </section>
  );
}

/**
 * One half of the digest. Renders nothing when empty rather than an "Overdue
 * (0)" heading — a zero here is good news, and good news does not need a row.
 */
function TaskGroup({
  heading,
  href,
  tasks,
  overdue = false,
}: {
  heading: string;
  /** Where the full list of this group lives, when there is one. */
  href?: string;
  tasks: WithOwner<WithAuthor<Task>>[];
  overdue?: boolean;
}) {
  if (tasks.length === 0) return null;

  return (
    <div className="flex flex-col gap-2">
      <h3 className="text-xs font-medium uppercase tracking-wide text-muted-foreground">
        {href === undefined ? (
          `${heading} (${tasks.length})`
        ) : (
          <Link href={href} className="underline underline-offset-4">
            {heading} ({tasks.length})
          </Link>
        )}
      </h3>

      <ul className="flex flex-col gap-2">
        {tasks.map((task) => (
          <li
            key={task.id}
            className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1 rounded-md border p-3"
          >
            <span className="text-sm font-medium">{task.title}</span>
            <span className="flex items-baseline gap-3 text-xs text-muted-foreground">
              {task.owner_href === null ? (
                // Owner deleted, or no longer the caller's to see. owner_id
                // carries no foreign key, so nothing cascaded. Shown without a
                // link rather than as a dead one, exactly as /tasks does.
                <span>{task.owner_label}</span>
              ) : (
                <Link
                  href={task.owner_href}
                  className="underline underline-offset-4"
                >
                  {task.owner_label}
                </Link>
              )}
              <time
                dateTime={task.due_date ?? undefined}
                className={overdue ? "text-destructive" : undefined}
              >
                {overdue ? "Overdue — " : ""}
                {formatDate(task.due_date)}
              </time>
            </span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/**
 * Admins only: how many merchants still have no city or state.
 *
 * Merchants that predate the location columns (20261013130000) have none —
 * only new merchants are required to — so this is where an admin finds out how
 * many, and it links to the
 * read-only list that names them. Renders nothing for a rep — the page is
 * admin-only, and RLS would give a rep only their own count anyway, which is a
 * number with nowhere to go.
 *
 * A Callout and NOT a StatCard, deliberately. Every StatCard on this page (the strip) is
 * one of the strip's figures — the retired e2e/dashboard-filters.spec.ts cross-read them
 * as a set, and "a date range in the past empties every figure" is the page's
 * contract. This count ignores the filters, so as a card it was a figure that
 * broke that promise; it went red in four specs and was moved. It also renders
 * nothing at zero: a permanent "0 merchants" line is wallpaper.
 */
async function MissingLocationCount() {
  const profile = await requireUser();
  if (profile.role !== "admin") return null;

  const supabase = await createClient();
  const { count, error } = await supabase
    .from("merchants")
    .select("id", { count: "exact", head: true })
    .or(MISSING_LOCATION_FILTER);

  if (error) {
    return (
      <p className="text-sm text-destructive">
        Could not count merchants missing a location: {error.message}
      </p>
    );
  }
  if (!count) return null;

  return (
    <Callout tone="warning">
      <p data-testid="missing-location-count">
        <strong>{count}</strong>{" "}
        {count === 1 ? "merchant has" : "merchants have"} no city or state.{" "}
        <Link
          href="/admin/merchants/missing-location"
          className="underline underline-offset-4"
        >
          Review merchants missing a location
        </Link>
      </p>
    </Callout>
  );
}

async function DashboardHeader() {
  const profile = await requireUser();

  return (
    <PageHeader title={`Welcome back, ${profile.full_name}`}>
      <div className="mt-1">
        <Badge variant="secondary">{profile.role}</Badge>
      </div>
    </PageHeader>
  );
}

export default function DashboardPage({
  searchParams,
}: {
  searchParams: Promise<DashboardSearchParams>;
}) {
  // The grid of nav buttons that used to be here is gone: the sidebar does
  // navigation now, and a second copy of the same links is just something else
  // to keep in step with lib/nav.ts.
  //
  // searchParams is passed down UNAWAITED. Awaiting it here would pull the
  // dynamic read outside the Suspense boundary, which cacheComponents rejects
  // at build time — the same rule the lead detail page follows for params.
  return (
    <PageShell width="detail">
      {/* cacheComponents: true in next.config.ts means dynamic data fetching
          must sit inside a Suspense boundary. Three boundaries rather than one
          so the greeting doesn't wait on the counts, and the counts don't wait
          on the digest. */}
      <Suspense
        fallback={<p className="text-sm text-muted-foreground">Loading…</p>}
      >
        <DashboardHeader />
      </Suspense>

      <Suspense fallback={<StatsSkeleton />}>
        <DashboardOverview searchParams={searchParams} />
      </Suspense>

      {/* A SEPARATE boundary, and separate data. The digest is the signed-in
          user's own tasks and takes no part in the filters above: it reads
          profile.id, never searchParams, so no combination of filters can
          change, empty or widen it. Keeping it outside DashboardOverview is
          what makes that structural rather than a promise. */}
      <Suspense
        fallback={
          <p className="text-sm text-muted-foreground">Loading your tasks…</p>
        }
      >
        <DashboardTasks />
      </Suspense>

      {/* Outside every boundary above for the same reason as the digest: it
          is not a count and takes no part in the filters. The search is
          client-side and needs no data to render, so it has no Suspense of its
          own. */}
      <Suspense fallback={null}>
        <MissingLocationCount />
      </Suspense>

      <CityAccountsSearch />
    </PageShell>
  );
}

function StatsSkeleton() {
  return (
    <div className="grid grid-cols-2 gap-2 sm:grid-cols-5">
      {[0, 1, 2, 3, 4].map((i) => (
        <div
          key={i}
          className="h-[58px] animate-pulse rounded-xl border bg-card"
        />
      ))}
    </div>
  );
}
