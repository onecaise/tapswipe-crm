/**
 * A small trend line, plain inline SVG (no chart dependency). Decorative: the
 * card states the number and its caption names the month, so the line is
 * aria-hidden. A null point (a month with no data) breaks the line rather than
 * being drawn as zero. Colour comes from `currentColor`, so the caller picks a
 * token class.
 */
export function Sparkline({
  values,
  width = 96,
  height = 28,
  className,
}: {
  values: readonly (number | null)[];
  width?: number;
  height?: number;
  className?: string;
}) {
  const points = values.map((v, i) => ({ v, i }));
  const real = points.filter((p): p is { v: number; i: number } => p.v !== null && Number.isFinite(p.v));
  if (real.length < 2) {
    return <svg width={width} height={height} aria-hidden className={className} data-testid="sparkline" data-points={real.length} />;
  }
  const min = Math.min(...real.map((p) => p.v));
  const max = Math.max(...real.map((p) => p.v));
  const pad = 2;
  const x = (i: number) => pad + (i * (width - pad * 2)) / Math.max(1, values.length - 1);
  const y = (v: number) => (max === min ? height / 2 : pad + (1 - (v - min) / (max - min)) * (height - pad * 2));

  // One path, with a move-to after every gap.
  let d = "";
  let pen = false;
  for (const p of points) {
    if (p.v === null || !Number.isFinite(p.v)) {
      pen = false;
      continue;
    }
    d += `${pen ? "L" : "M"}${x(p.i).toFixed(1)},${y(p.v).toFixed(1)} `;
    pen = true;
  }
  const last = real.at(-1)!;

  return (
    <svg
      width={width}
      height={height}
      viewBox={`0 0 ${width} ${height}`}
      aria-hidden
      className={className}
      data-testid="sparkline"
      data-points={real.length}
    >
      <path d={d.trim()} fill="none" stroke="currentColor" strokeWidth={1.75} strokeLinejoin="round" strokeLinecap="round" />
      <circle cx={x(last.i)} cy={y(last.v)} r={2.25} fill="currentColor" />
    </svg>
  );
}
