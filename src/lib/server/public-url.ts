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
