"use client";

import { useMemo, useRef, useState } from "react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ChevronsUpDownIcon,
  FileWarningIcon,
  SearchIcon,
} from "lucide-react";

import {
  DEFAULT_USER_SORT,
  ROLE_LABELS,
  USER_TABS,
  USER_TAB_LABELS,
  cannotSubmitPreApps,
  nextSort,
  tabCounts,
  visibleUsers,
  type ListedUser,
  type RoleFilter,
  type UserSort,
  type UserSortKey,
  type UserTab,
} from "@/lib/manage-users";
import { EMPTY, formatText } from "@/lib/format";
import {
  canHavePartners,
  indexDelegations,
  partnerCandidates,
  type Delegation,
  type PartnerIndex,
} from "@/lib/partner-logins";
import { cn } from "@/lib/utils";
import { UserDetailsPanel } from "@/components/user-details-panel";
import { UserRowActions } from "@/components/user-row-actions";
import { UserStatus } from "@/components/user-status";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";

/**
 * Manage Users' list: search, Active / Deactivated / All tabs, a role filter,
 * sortable headers, and the rows themselves (a table where the list is 42rem
 * wide or more, cards below that).
 *
 * All of it runs over the list the page already read; nothing here narrows
 * what the server returns. The rules are lib/manage-users.ts, pinned by
 * tests/unit/manage-users.test.ts.
 *
 * A row shows who (name, the full email, agent number), role and one status,
 * plus a ⋯ menu for the account actions. Everything else is in the details
 * panel, opened by clicking the row.
 *
 * `delegations` is null unless PARTNER_LOGIN_UI is on (the page decides, on
 * the server); with it null nothing about partner logins is rendered.
 */
export function ManageUsersList({
  users,
  viewerId,
  delegations = null,
}: {
  users: ListedUser[];
  viewerId: string;
  /** Live partner logins; null when the feature is off. */
  delegations?: Delegation[] | null;
}) {
  const partnerIndex = useMemo(
    () => (delegations === null ? null : indexDelegations(users, delegations)),
    [users, delegations],
  );
  const [query, setQuery] = useState("");
  const [tab, setTab] = useState<UserTab>("active");
  const [role, setRole] = useState<RoleFilter>("all");
  const [sort, setSort] = useState<UserSort>(DEFAULT_USER_SORT);
  const [openId, setOpenId] = useState<string | null>(null);

  const counts = useMemo(() => tabCounts(users, query, role), [users, query, role]);
  const shown = useMemo(
    () => visibleUsers(users, { query, tab, role, sort }),
    [users, query, tab, role, sort],
  );
  // The latest copy, so an edit made in the panel shows there after refresh.
  const openUser = openId === null ? null : users.find((u) => u.id === openId) ?? null;

  const filtered = query.trim() !== "" || role !== "all";

  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 md:flex-row md:items-end md:justify-between">
        <div className="relative w-full md:max-w-sm">
          <label htmlFor="users-search" className="sr-only">
            Search users
          </label>
          <SearchIcon
            aria-hidden
            className="pointer-events-none absolute left-3 top-1/2 size-4 -translate-y-1/2 text-muted-foreground"
          />
          <Input
            id="users-search"
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder="Search name, email or agent #"
            autoComplete="off"
            className="min-h-10 pl-9 text-sm"
          />
        </div>
        <div className="flex items-center gap-2">
          <label htmlFor="users-role" className="text-sm text-muted-foreground">
            Role
          </label>
          <select
            id="users-role"
            value={role}
            onChange={(event) => setRole(event.target.value as RoleFilter)}
            className="min-h-10 rounded-lg border border-input bg-card px-3 text-sm focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
          >
            <option value="all">All roles</option>
            <option value="admin">Admin</option>
            <option value="agent">Agent</option>
          </select>
        </div>
      </div>

      <StatusTabs tab={tab} counts={counts} onChange={setTab} />

      <div
        role="tabpanel"
        id="users-tabpanel"
        aria-labelledby={`users-tab-${tab}`}
        className="flex flex-col gap-3"
      >
        <p className="text-sm text-muted-foreground" aria-live="polite">
          {shown.length === 1 ? "1 user" : `${shown.length} users`}
          {filtered ? " match" : ""}
        </p>

        {shown.length === 0 ? (
          <div className="flex flex-col items-start gap-2 rounded-xl border bg-card p-5 text-sm">
            <p>{users.length === 0 ? "No users found." : "No users match."}</p>
            {filtered && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                className="min-h-10"
                onClick={() => {
                  setQuery("");
                  setRole("all");
                }}
              >
                Clear search and filter
              </Button>
            )}
          </div>
        ) : (
          // Table or cards by the list's OWN width, not the viewport's: with
          // the sidebar pinned, a 768px iPad leaves about 460px, too narrow
          // for six columns, while the same iPad with the sidebar hidden has
          // room. 42rem is where the name and email column still gets ~170px.
          <div className="[container-type:inline-size]">
            <div className="hidden [@container(min-width:42rem)]:block">
              <UsersTable
                users={shown}
                viewerId={viewerId}
                sort={sort}
                onSort={(key) => setSort((current) => nextSort(current, key))}
                onOpen={setOpenId}
                partnerIndex={partnerIndex}
              />
            </div>
            <ul
              className="flex flex-col gap-3 [@container(min-width:42rem)]:hidden"
              aria-label="Users"
            >
              {shown.map((user) => (
                <UserCard
                  key={user.id}
                  user={user}
                  isSelf={user.id === viewerId}
                  onOpen={() => setOpenId(user.id)}
                  partnerIndex={partnerIndex}
                />
              ))}
            </ul>
          </div>
        )}
      </div>

      {openUser && (
        <UserDetailsPanel
          key={openUser.id}
          user={openUser}
          isSelf={openUser.id === viewerId}
          onClose={() => setOpenId(null)}
          partnerOf={partnerIndex?.partnerOf.get(openUser.id) ?? null}
          partners={partnerIndex ? (partnerIndex.partnersOf.get(openUser.id) ?? []) : null}
          canHavePartners={partnerIndex !== null && canHavePartners(openUser, partnerIndex)}
          candidates={
            partnerIndex === null ? [] : partnerCandidates(users, partnerIndex, openUser.id)
          }
        />
      )}
    </div>
  );
}

/**
 * Tabs, by the ARIA pattern: one tab stop, arrow keys (and Home / End) move
 * between them and select as they go.
 */
function StatusTabs({
  tab,
  counts,
  onChange,
}: {
  tab: UserTab;
  counts: Record<UserTab, number>;
  onChange: (tab: UserTab) => void;
}) {
  const refs = useRef<Record<UserTab, HTMLButtonElement | null>>({
    active: null,
    deactivated: null,
    all: null,
  });

  const move = (next: UserTab) => {
    onChange(next);
    refs.current[next]?.focus();
  };

  return (
    <div role="tablist" aria-label="Account status" className="flex flex-wrap gap-2">
      {USER_TABS.map((option, index) => {
        const selected = option === tab;
        return (
          <button
            key={option}
            ref={(element) => {
              refs.current[option] = element;
            }}
            type="button"
            role="tab"
            id={`users-tab-${option}`}
            aria-selected={selected}
            aria-controls="users-tabpanel"
            tabIndex={selected ? 0 : -1}
            onClick={() => onChange(option)}
            onKeyDown={(event) => {
              const last = USER_TABS.length - 1;
              const to =
                event.key === "ArrowRight"
                  ? USER_TABS[index === last ? 0 : index + 1]
                  : event.key === "ArrowLeft"
                    ? USER_TABS[index === 0 ? last : index - 1]
                    : event.key === "Home"
                      ? USER_TABS[0]
                      : event.key === "End"
                        ? USER_TABS[last]
                        : null;
              if (to) {
                event.preventDefault();
                move(to);
              }
            }}
            // FilterTabs' chip look: black when selected, never brand red.
            className={cn(
              "inline-flex min-h-10 items-center gap-2 rounded-full px-4 text-sm font-semibold transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2",
              selected
                ? "bg-foreground text-card"
                : "bg-muted text-muted-foreground hover:text-foreground",
            )}
          >
            {USER_TAB_LABELS[option]}
            <span
              className={cn(
                "rounded-full px-1.5 text-xs tabular-nums",
                selected ? "bg-card/20" : "bg-card",
              )}
            >
              {counts[option]}
            </span>
          </button>
        );
      })}
    </div>
  );
}

const SORTABLE: { key: UserSortKey; label: string }[] = [
  { key: "name", label: "Name" },
  { key: "role", label: "Role" },
  { key: "status", label: "Status" },
  { key: "created", label: "Created" },
];

function SortHeader({
  sortKey,
  label,
  sort,
  onSort,
  className,
}: {
  sortKey: UserSortKey;
  label: string;
  sort: UserSort;
  onSort: (key: UserSortKey) => void;
  className?: string;
}) {
  const active = sort.key === sortKey;
  const Icon = !active ? ChevronsUpDownIcon : sort.dir === "asc" ? ArrowUpIcon : ArrowDownIcon;
  return (
    <TableHead
      className={className}
      aria-sort={active ? (sort.dir === "asc" ? "ascending" : "descending") : "none"}
    >
      <button
        type="button"
        onClick={() => onSort(sortKey)}
        className={cn(
          // uppercase and tracking again: a <button> resets the header's text-transform.
          "-ml-2 inline-flex min-h-10 items-center gap-1 rounded-md px-2 font-semibold uppercase tracking-wide hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
          active && "text-foreground",
        )}
      >
        {label}
        <Icon aria-hidden className={cn("size-3.5", !active && "opacity-50")} />
      </button>
    </TableHead>
  );
}

function UsersTable({
  users,
  viewerId,
  sort,
  onSort,
  onOpen,
  partnerIndex,
}: {
  users: ListedUser[];
  viewerId: string;
  sort: UserSort;
  onSort: (key: UserSortKey) => void;
  onOpen: (id: string) => void;
  partnerIndex: PartnerIndex | null;
}) {
  const header = (key: UserSortKey, className?: string) => {
    const column = SORTABLE.find((c) => c.key === key)!;
    return (
      <SortHeader
        sortKey={key}
        label={column.label}
        sort={sort}
        onSort={onSort}
        className={className}
      />
    );
  };

  return (
    <Table>
      <TableHeader>
        <TableRow>
          {header("name")}
          <TableHead className="w-24">Agent #</TableHead>
          {header("role", "w-24")}
          {header("status", "w-36")}
          {header("created", "w-28")}
          <TableHead className="w-14 text-right">
            <span className="sr-only">Actions</span>
          </TableHead>
        </TableRow>
      </TableHeader>
      <TableBody>
        {users.map((user) => (
          <TableRow
            key={user.id}
            data-user-id={user.id}
            className="cursor-pointer"
            onClick={() => onOpen(user.id)}
          >
            <TableCell className="whitespace-normal py-3">
              <NameBlock
                user={user}
                isSelf={user.id === viewerId}
                onOpen={() => onOpen(user.id)}
                partnerOfName={partnerIndex?.partnerOf.get(user.id)?.principalName ?? null}
              />
            </TableCell>
            <TableCell className="font-mono text-sm [overflow-wrap:anywhere] whitespace-normal">
              {user.agent_number ?? EMPTY}
            </TableCell>
            <TableCell>
              <RoleBadge role={user.role} />
            </TableCell>
            <TableCell className="whitespace-normal">
              <UserStatus user={user} />
            </TableCell>
            <TableCell className="text-sm text-muted-foreground">
              {user.created_label}
            </TableCell>
            <TableCell className="py-1 text-right">
              <UserRowActions
                userId={user.id}
                fullName={user.full_name}
                email={user.email}
                role={user.role}
                isActive={user.is_active}
                isSelf={user.id === viewerId}
                partner={partnerFor(partnerIndex, user.id)}
              />
            </TableCell>
          </TableRow>
        ))}
      </TableBody>
    </Table>
  );
}

const CANT_SUBMIT = "Can't submit pre-apps yet: legal names missing";

function partnerFor(index: PartnerIndex | null, userId: string) {
  const link = index?.partnerOf.get(userId);
  return link ? { delegationId: link.delegationId, principalName: link.principalName } : null;
}

/** "Partner of <rep>": a fact about the account, not a status, so no status colour. */
function PartnerTag({ principalName }: { principalName: string }) {
  return (
    <Badge variant="outline" data-testid="partner-of-tag">
      Partner of {principalName}
    </Badge>
  );
}

/** A role is not a status: no status colour, and never brand red. */
function RoleBadge({ role }: { role: ListedUser["role"] }) {
  return (
    <Badge variant="secondary">{ROLE_LABELS[role]}</Badge>
  );
}

/**
 * The name (a button, so the panel opens from the keyboard too) over the full
 * email. The email wraps where it must rather than being cut off: it is the one
 * thing an admin has to read here, and two reps can share a name.
 */
function NameBlock({
  user,
  isSelf,
  onOpen,
  partnerOfName = null,
}: {
  user: ListedUser;
  isSelf: boolean;
  onOpen: () => void;
  partnerOfName?: string | null;
}) {
  // A partner login never has legal names of their own; the warning is the rep's.
  const blocked = partnerOfName === null && cannotSubmitPreApps(user);
  return (
    <div className="flex min-w-0 flex-col gap-0.5">
      <span className="flex flex-wrap items-center gap-x-2 gap-y-0.5">
        <button
          type="button"
          aria-haspopup="dialog"
          onClick={(event) => {
            event.stopPropagation();
            onOpen();
          }}
          className="rounded-sm text-left text-sm font-semibold [overflow-wrap:anywhere] hover:underline focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        >
          {user.full_name}
        </button>
        {isSelf && <span className="text-sm text-muted-foreground">you</span>}
        {partnerOfName !== null && <PartnerTag principalName={partnerOfName} />}
        {blocked && (
          // Amber, the "waiting on someone" colour; the details panel says
          // the same in words. role="img" so its label is read out.
          <span
            role="img"
            aria-label={CANT_SUBMIT}
            title={CANT_SUBMIT}
            className="inline-flex text-warning"
            data-testid="cant-submit-icon"
          >
            <FileWarningIcon aria-hidden className="size-4" />
          </span>
        )}
      </span>
      <span className="text-sm text-muted-foreground [overflow-wrap:anywhere]">
        <EmailText email={user.email} />
      </span>
    </div>
  );
}

/**
 * An address with a line-break opportunity before the "@", so a narrow column
 * breaks it as "first.last" / "@company.com" rather than mid-word. Still breaks
 * anywhere if one half alone is too long, so it is never cut off.
 */
function EmailText({ email }: { email: string | null }) {
  const text = formatText(email);
  const at = text.indexOf("@");
  if (at <= 0) return <>{text}</>;
  return (
    <>
      {text.slice(0, at)}
      <wbr />
      {text.slice(at)}
    </>
  );
}

function UserCard({
  user,
  isSelf,
  onOpen,
  partnerIndex,
}: {
  user: ListedUser;
  isSelf: boolean;
  onOpen: () => void;
  partnerIndex: PartnerIndex | null;
}) {
  return (
    <li
      data-user-id={user.id}
      className="flex cursor-pointer flex-col gap-3 rounded-xl border bg-card p-4"
      onClick={onOpen}
    >
      <div className="flex items-start gap-2">
        <div className="min-w-0 flex-1">
          <NameBlock
            user={user}
            isSelf={isSelf}
            onOpen={onOpen}
            partnerOfName={partnerIndex?.partnerOf.get(user.id)?.principalName ?? null}
          />
        </div>
        <UserRowActions
          userId={user.id}
          fullName={user.full_name}
          email={user.email}
          role={user.role}
          isActive={user.is_active}
          isSelf={isSelf}
          partner={partnerFor(partnerIndex, user.id)}
        />
      </div>
      <div className="flex flex-wrap items-start gap-2">
        <RoleBadge role={user.role} />
        <UserStatus user={user} />
        {user.agent_number && (
          <span className="ml-auto font-mono text-sm text-muted-foreground">
            #{user.agent_number}
          </span>
        )}
      </div>
    </li>
  );
}
