/** One labelled value on the merchant page's tabs (a <dt>/<dd> pair inside a <dl>). */
export function Field({ label, children }: { label: string; children: React.ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <dt className="text-xs uppercase tracking-wide text-muted-foreground">{label}</dt>
      <dd className="text-sm">{children}</dd>
    </div>
  );
}

/** What a tab shows while its reads stream in. */
export function TabFallback() {
  return <p className="text-sm text-muted-foreground">Loading…</p>;
}
