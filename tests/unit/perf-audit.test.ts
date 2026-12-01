import { readFileSync } from "node:fs";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { afterEach, describe, expect, it, vi } from "vitest";

import { NAV_GROUPS } from "@/lib/nav";
import { register } from "@/instrumentation";
import DashboardLoading from "@/app/(app)/dashboard/loading";
import AppLoading from "@/app/(app)/loading";
import TabLoading from "@/app/(app)/merchants/[id]/(tabs)/loading";
import LedgerLoading from "@/app/(app)/payouts/[period]/loading";

/**
 * What the performance audit changed in behaviour (docs/claude/perf-audit.md).
 * The parallelised reads change no output, and the page specs cover that; these
 * pin the three things that are new.
 */

describe("sidebar prefetching", () => {
  const items = NAV_GROUPS.flatMap((group) => group.items);

  it("prefetches only the four most-used pages on view", () => {
    expect(items.filter((item) => item.prefetchOnView).map((item) => item.href)).toEqual([
      "/dashboard",
      "/leads",
      "/merchants",
      "/payouts",
    ]);
  });

  it("passes prefetch={false} (hover-only) for every other link", () => {
    const source = readFileSync("components/sidebar-nav-list.tsx", "utf8");
    expect(source).toContain("prefetch={item.prefetchOnView ? undefined : false}");
  });
});

describe("route loading skeletons", () => {
  const cases = [
    ["(app)", AppLoading],
    ["dashboard", DashboardLoading],
    ["payouts month", LedgerLoading],
    ["merchant tab", TabLoading],
  ] as const;

  it.each(cases)("%s announces loading and shows no text that could pass for data", (_, Loading) => {
    const html = renderToStaticMarkup(createElement(Loading));
    expect(html).toContain('role="status"');
    expect(html).toContain('aria-label="Loading"');
    // Nothing but empty blocks: no figure, name or word between tags.
    expect(html.replace(/<[^>]*>/g, "")).toBe("");
  });
});

describe("instrumentation", () => {
  const original = globalThis.fetch;
  afterEach(() => {
    globalThis.fetch = original;
    vi.unstubAllEnvs();
  });

  it("leaves fetch untouched unless PERF_TRACE=1", async () => {
    vi.stubEnv("PERF_TRACE", "");
    await register();
    expect(globalThis.fetch).toBe(original);
  });

  it("wraps fetch when PERF_TRACE=1", async () => {
    vi.stubEnv("PERF_TRACE", "1");
    await register();
    expect(globalThis.fetch).not.toBe(original);
  });
});
