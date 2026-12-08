/** "0.5.2" < "0.5.10" < "1.0": numeric parts compared in order, missing = 0.
 *  Anything unreadable compares as equal (no false "out of date"). */
export function compareVersions(a: string, b: string): number {
  const parse = (v: string) => (/^\d+(\.\d+){0,3}$/.test(v.trim()) ? v.trim().split(".").map(Number) : null);
  const x = parse(a);
  const y = parse(b);
  if (!x || !y) return 0;
  for (let i = 0; i < Math.max(x.length, y.length); i++) {
    const d = (x[i] ?? 0) - (y[i] ?? 0);
    if (d !== 0) return d < 0 ? -1 : 1;
  }
  return 0;
}

/** The copy in this browser is older than the one this ARIA hands out. */
export function extensionOutdated(installed: string | null | undefined, latest: string | null | undefined): boolean {
  return Boolean(installed && latest && compareVersions(installed, latest) < 0);
}
