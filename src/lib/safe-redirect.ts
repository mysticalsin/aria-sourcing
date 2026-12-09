/**
 * The same-origin path to send someone to after sign-in, or "/".
 *
 * The target is resolved the way the browser will resolve it and its origin is
 * compared: a prefix check alone misses `/\host`, `/<TAB>/host` (the URL parser
 * drops tabs and newlines) and the other forms a browser turns into `//host`.
 */
export function sameOriginPath(raw: string, origin: string): string {
  if (!origin || !raw.startsWith("/") || raw.startsWith("//")) return "/";
  try {
    const target = new URL(raw, origin);
    return target.origin === origin ? `${target.pathname}${target.search}${target.hash}` : "/";
  } catch {
    return "/";
  }
}
