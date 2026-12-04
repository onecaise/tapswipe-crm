import { BellIcon, SearchIcon } from "lucide-react";
import { Suspense } from "react";

import { AccountScopeSwitch } from "@/components/account-scope-switch";
import { GlobalSearch } from "@/components/global-search";
import { LogoutButton } from "@/components/logout-button";
import { NotificationsBell } from "@/components/notifications-bell";
import {
  SidebarCollapseToggle,
  SidebarTrigger,
} from "@/components/sidebar-drawer";
import { requireUser } from "@/lib/auth";
import { parseAccountScope } from "@/lib/account-scope";
import {
  accountScopeCookie,
  accountScopeEligibleFor,
} from "@/lib/account-scope-server";
import { countNotifications, notificationsFloor } from "@/lib/notifications";
import { createClient } from "@/lib/supabase/server";

/**
 * The 60px bar above the main content.
 *
 * Deliberately neutral — white, no red or black fill — so it doesn't compete
 * with the sidebar for attention.
 *
 * The bell is no longer presentational. Its badge is a per-caller count, which
 * makes it dynamic data, so it streams inside a Suspense boundary the same way
 * the sidebar's nav and ticket pill do — cacheComponents rejects an unsuspended
 * profile read. The fallback is the bell with a zero count rather than nothing:
 * the icon is part of the bar's layout, and having it pop in afterwards shifts
 * the header. A count that briefly reads zero is the right failure — it
 * understates, and understating is what the real value does the rest of the time
 * anyway.
 *
 * It also carries the hamburger that opens the sidebar below the `md`
 * breakpoint. That control belongs here rather than in the sidebar for the
 * obvious reason — the panel it opens is off-screen — and it is why the bar's
 * horizontal padding drops to 16px on a phone: at `px-7` the trigger, the search
 * box, the bell and sign-out did not fit 375px without the search box being
 * squeezed to nothing.
 *
 * It also carries the app's only sign-out control. In here rather than on each
 * page so it is present everywhere inside the shell by construction — and, for
 * the same reason, absent from /auth/* and /, which are outside this route
 * group and have no topbar at all. That is a structural guarantee rather than a
 * check someone has to remember: there is nothing conditional to get wrong.
 */
export function AppTopbar() {
  return (
    // print:hidden here rather than a bare `header` selector in globals.css,
    // which also matched every printable document's own <header>. See the note
    // in the print block there.
    <header className="sticky top-0 z-10 flex h-[60px] shrink-0 items-center justify-between gap-2 border-b bg-card px-4 sm:gap-4 sm:px-7 print:hidden">
      {/* Before the search box, so it is the first thing in the tab order and
          the first thing a thumb reaches. Hidden from md up, where the sidebar
          it opens is pinned anyway. */}
      <SidebarTrigger />
      {/* Its md-and-up counterpart: hides the pinned column for a full-width
          page, and is the way back. Exactly one of the two is ever shown. */}
      <SidebarCollapseToggle />

      {/* The search box learns from the server whether the caller is an admin
          (the Users group) and whether "My accounts" is on. A rep is told
          neither, and the database refuses them both anyway. */}
      <Suspense fallback={<SearchFallback />}>
        <SearchWithScope />
      </Suspense>

      {/* Grouped so justify-between pushes the pair right as one unit. */}
      <div className="flex shrink-0 items-center gap-1">
        {/* An eligible admin only (lib/account-scope.ts), decided here on the
            server, so a rep's page never contains the switch. */}
        <Suspense fallback={null}>
          <ScopeSwitch />
        </Suspense>

        <Suspense fallback={<BellFallback />}>
          <BellWithCount />
        </Suspense>

        {/* Not suspended, and that asymmetry is deliberate rather than an
            oversight: unlike the bell, the sidebar nav and BugReportLauncher,
            this reads no profile and takes no props, so there is nothing
            dynamic for cacheComponents to object to. It therefore paints with
            the bar instead of streaming in — which is the right behaviour for
            the control someone reaches for when they want out. */}
        <LogoutButton />
      </div>
    </header>
  );
}

async function ScopeSwitch() {
  const profile = await requireUser();
  if (!(await accountScopeEligibleFor(profile))) return null;
  const cookieMode = parseAccountScope(await accountScopeCookie()) ?? "everyone";
  return <AccountScopeSwitch cookieMode={cookieMode} />;
}

async function SearchWithScope() {
  const profile = await requireUser();
  const isAdmin = profile.role === "admin";
  const eligible = isAdmin && (await accountScopeEligibleFor(profile));
  const cookieScope = eligible ? (parseAccountScope(await accountScopeCookie()) ?? "everyone") : "everyone";
  return <GlobalSearch isAdmin={isAdmin} cookieScope={cookieScope} ownerId={eligible ? profile.id : null} />;
}

async function BellWithCount() {
  const profile = await requireUser();
  const supabase = await createClient();

  // Tier 1 read: RLS scopes both counts inside countNotifications, so an agent's
  // badge counts their own new rows and an admin's counts the company's. No role
  // branch here, and none wanted — see lib/notifications.ts.
  const count = await countNotifications(supabase, notificationsFloor(profile));

  return <NotificationsBell initialCount={count} />;
}

/**
 * The search box's footprint while the caller's role streams in: the same
 * pill, inert. Not the live box, which reads the URL (useSearchParams), and a
 * fallback reading it would sit outside the boundary it is the fallback of.
 */
function SearchFallback() {
  return (
    <div className="relative w-full max-w-sm" aria-hidden>
      <SearchIcon
        size={16}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
      />
      <div className="h-9 w-full rounded-full bg-muted" />
    </div>
  );
}

/**
 * The same 36px hit area the real bell occupies, so nothing moves when it
 * arrives. Not the live component with initialCount={0}: that would mount, be
 * clickable, and advance the watermark against a count it never knew.
 */
function BellFallback() {
  return (
    <div className="relative shrink-0">
      <div className="flex h-9 w-9 items-center justify-center rounded-md">
        <BellIcon size={18} className="text-muted-foreground" aria-hidden />
      </div>
    </div>
  );
}
