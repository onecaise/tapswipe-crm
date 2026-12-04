"use client";

import Link from "next/link";
import { useSearchParams } from "next/navigation";
import { useEffect, useId, useRef, useState } from "react";
import { Loader2Icon, SearchIcon, UserIcon } from "lucide-react";

import { createClient } from "@/lib/supabase/client";
import {
  ACCOUNT_SCOPE_PARAM,
  parseAccountScope,
  type AccountScopeMode,
} from "@/lib/account-scope";
import {
  MIN_SEARCH_LENGTH,
  SEARCH_KIND_META,
  type SearchHit,
  type UserHit,
  groupHits,
  userReportHref,
} from "@/lib/search";
import { cn } from "@/lib/utils";

/** Long enough that typing a name isn't one request per keystroke. */
const DEBOUNCE_MS = 250;

/** Per record kind, matching the RPC's own default. */
const LIMIT_PER_KIND = 5;

/**
 * The top bar's search box.
 *
 * Calls the `search_crm` RPC from the browser through the anon-key client. That
 * is safe *because* the function is SECURITY INVOKER: the caller's JWT reaches
 * Postgres, their own select policies scope every table the function reads, and
 * an agent physically cannot get back a record their list pages would hide. No
 * filtering happens here, and none should be added — a filter in the browser
 * would be a second copy of the access rule, free to drift from the policies.
 */
export function GlobalSearch({
  isAdmin,
  cookieScope,
  ownerId,
}: {
  /** Adds the Users group (search_users(), which returns nothing to anyone else). */
  isAdmin: boolean;
  /** The remembered "Everyone / My accounts" choice; ?scope= overrides it. */
  cookieScope: AccountScopeMode;
  /** The caller's own id when they have the switch, else null. */
  ownerId: string | null;
}) {
  const listboxId = useId();
  const searchParams = useSearchParams();
  // "My accounts" narrows the records to the admin's own (search_crm's
  // owner_id_input, ANDed with RLS). Never applied without the switch.
  const scopeMode = parseAccountScope(searchParams.get(ACCOUNT_SCOPE_PARAM)) ?? cookieScope;
  const owner = ownerId !== null && scopeMode === "mine" ? ownerId : null;

  const [term, setTerm] = useState("");
  const [hits, setHits] = useState<SearchHit[]>([]);
  const [users, setUsers] = useState<UserHit[]>([]);
  const [searching, setSearching] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [open, setOpen] = useState(false);

  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const trimmed = term.trim();
  const tooShort = trimmed.length < MIN_SEARCH_LENGTH;

  useEffect(() => {
    if (tooShort) {
      // Skipping the request the function would answer with zero rows anyway.
      setHits([]);
      setUsers([]);
      setSearching(false);
      setError(null);
      return;
    }

    // Guards against an earlier, slower response overwriting a later one — the
    // reason results can otherwise flicker back to a previous term.
    let current = true;
    setSearching(true);

    const timer = setTimeout(async () => {
      const supabase = createClient();
      const [records, people] = await Promise.all([
        supabase.rpc("search_crm", {
          query_input: trimmed,
          limit_input: LIMIT_PER_KIND,
          owner_id_input: owner,
        }),
        // Admins only, and the function says so too: it returns no rows to
        // anyone else, so a rep who called it would find nobody.
        isAdmin
          ? supabase.rpc("search_users", { query_input: trimmed, limit_input: LIMIT_PER_KIND })
          : Promise.resolve({ data: [] as UserHit[], error: null }),
      ]);

      if (!current) return;

      const rpcError = records.error ?? people.error;
      if (rpcError) {
        setError(rpcError.message);
        setHits([]);
        setUsers([]);
      } else {
        setError(null);
        setHits((records.data ?? []) as SearchHit[]);
        setUsers((people.data ?? []) as UserHit[]);
      }
      setSearching(false);
    }, DEBOUNCE_MS);

    return () => {
      current = false;
      clearTimeout(timer);
    };
  }, [trimmed, tooShort, owner, isAdmin]);

  // Pointerdown rather than blur: a blur handler fires before the click that
  // caused it, so closing on blur eats the click on a result.
  useEffect(() => {
    if (!open) return;

    const onPointerDown = (event: PointerEvent) => {
      if (!containerRef.current?.contains(event.target as Node)) {
        setOpen(false);
      }
    };

    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [open]);

  const close = () => {
    setOpen(false);
    inputRef.current?.blur();
  };

  /** Moves focus between the input and the result links with the arrow keys. */
  const onKeyDown = (event: React.KeyboardEvent<HTMLDivElement>) => {
    if (event.key === "Escape") {
      close();
      return;
    }

    if (event.key !== "ArrowDown" && event.key !== "ArrowUp") return;

    const links = Array.from(
      containerRef.current?.querySelectorAll<HTMLAnchorElement>(
        "[data-search-hit]",
      ) ?? [],
    );
    if (links.length === 0) return;

    event.preventDefault();
    const index = links.indexOf(document.activeElement as HTMLAnchorElement);

    if (event.key === "ArrowDown") {
      (index === -1 || index === links.length - 1
        ? links[0]
        : links[index + 1]
      ).focus();
    } else if (index <= 0) {
      inputRef.current?.focus();
    } else {
      links[index - 1].focus();
    }
  };

  const groups = groupHits(hits);
  const showPanel = open && !tooShort;

  return (
    <div
      ref={containerRef}
      className="relative w-full max-w-sm"
      onKeyDown={onKeyDown}
    >
      <SearchIcon
        size={16}
        className="pointer-events-none absolute left-3 top-1/2 -translate-y-1/2 text-muted-foreground"
        aria-hidden
      />
      <input
        ref={inputRef}
        type="text"
        // Not type="search": the WebKit clear button lands on top of the
        // spinner, and Escape already clears the panel.
        value={term}
        onChange={(event) => {
          setTerm(event.target.value);
          setOpen(true);
        }}
        onFocus={() => setOpen(true)}
        placeholder={isAdmin ? "Search records and users…" : "Search leads, merchants, tickets…"}
        aria-label="Search records"
        role="combobox"
        aria-expanded={showPanel}
        aria-controls={listboxId}
        aria-autocomplete="list"
        className="h-9 w-full rounded-full bg-muted pl-9 pr-9 text-sm text-foreground placeholder:text-muted-foreground focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
      />
      {searching && (
        <Loader2Icon
          size={15}
          className="absolute right-3 top-1/2 -translate-y-1/2 animate-spin text-muted-foreground"
          aria-hidden
        />
      )}

      {showPanel && (
        <div
          id={listboxId}
          className="absolute left-0 right-0 top-11 z-20 max-h-[70vh] overflow-y-auto rounded-xl border bg-popover p-1 shadow-lg"
        >
          {error !== null ? (
            <p className="px-3 py-2 text-sm text-destructive">
              Search failed: {error}
            </p>
          ) : groups.length === 0 && users.length === 0 ? (
            <p className="px-3 py-2 text-sm text-muted-foreground">
              {searching ? "Searching…" : `No matches for “${trimmed}”.`}
            </p>
          ) : (
            groups.map((group) => {
              const meta = SEARCH_KIND_META[group.kind];
              const Icon = meta.icon;

              return (
                <div key={group.kind} className="pb-1">
                  <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                    {meta.label}
                  </p>
                  {group.hits.map((hit) => (
                    <Link
                      key={`${hit.kind}-${hit.record_id}`}
                      href={meta.href(hit.record_id)}
                      data-search-hit
                      onClick={close}
                      className={cn(
                        "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm",
                        "hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                      )}
                    >
                      <Icon
                        size={15}
                        className="shrink-0 text-muted-foreground"
                        aria-hidden
                      />
                      <span className="min-w-0">
                        <span className="block truncate font-medium">
                          {hit.title}
                        </span>
                        {hit.subtitle !== null && hit.subtitle !== hit.title && (
                          <span className="block truncate text-xs text-muted-foreground">
                            {hit.subtitle}
                          </span>
                        )}
                      </span>
                    </Link>
                  ))}
                </div>
              );
            })
          )}
          {error === null && users.length > 0 && (
            <div className="pb-1" data-testid="search-users-group">
              <p className="px-3 pb-1 pt-2 text-[11px] font-semibold uppercase tracking-wider text-muted-foreground">
                Users
              </p>
              {users.map((user) => (
                <Link
                  key={user.user_id}
                  href={userReportHref(user.user_id)}
                  data-search-hit
                  onClick={close}
                  className={cn(
                    "flex items-center gap-2.5 rounded-lg px-3 py-2 text-sm",
                    "hover:bg-accent focus-visible:bg-accent focus-visible:outline-none",
                  )}
                >
                  <UserIcon size={15} className="shrink-0 text-muted-foreground" aria-hidden />
                  <span className="min-w-0">
                    <span className="block truncate font-medium">{user.full_name}</span>
                    <span className="block truncate text-xs text-muted-foreground">
                      {[user.agent_number ? `Agent # ${user.agent_number}` : null, user.email, user.is_active ? null : "inactive"]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  </span>
                </Link>
              ))}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
