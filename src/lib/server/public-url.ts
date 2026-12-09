// The app's public address for absolute links handed to third parties
// (OAuth redirect URIs). On a hosted deployment (Azure or other) it comes
// from NEXT_PUBLIC_APP_URL, so no localhost address leaks into a redirect.

const LOCAL_DEFAULT = "http://localhost:3000";

export function publicAppUrl(env: Record<string, string | undefined> = process.env): string {
  const raw = (env.NEXT_PUBLIC_APP_URL ?? "").trim().replace(/\/+$/, "");
  try {
    const url = new URL(raw);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : LOCAL_DEFAULT;
  } catch {
    return LOCAL_DEFAULT;
  }
}

/** The OAuth callback URI: the explicit setting, else {public URL}/auth/{provider}/callback. */
export function oauthRedirectUri(provider: "google" | "microsoft", env: Record<string, string | undefined> = process.env): string {
  const explicit = (provider === "google" ? env.GOOGLE_REDIRECT_URI : env.MICROSOFT_REDIRECT_URI)?.trim();
  return explicit || `${publicAppUrl(env)}/auth/${provider}/callback`;
}

/**
 * The origin to build redirects on in a route handler. Never req.url alone:
 * behind the container's standalone server it carries the listen address
 * (http://0.0.0.0:3000), not the address people reach the app at, so a
 * redirect built on it lands nowhere. The configured public URL wins; the
 * request's origin is the fallback when none is configured (`next dev`).
 */
export function redirectOrigin(requestUrl: string, env: Record<string, string | undefined> = process.env): string {
  const configured = (env.NEXT_PUBLIC_APP_URL ?? "").trim();
  if (configured) {
    try {
      const url = new URL(configured);
      if (url.protocol === "https:" || url.protocol === "http:") return url.origin;
    } catch {
      /* fall through to the request's origin */
    }
  }
  return new URL(requestUrl).origin;
}
