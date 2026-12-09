/**
 * Content Security Policy of ARIA's pages, with a fresh nonce per request
 * (src/proxy.ts). Next.js reads the nonce from the request's CSP header and
 * puts it on its own scripts, so every page is rendered per request
 * (src/app/layout.tsx calls connection()).
 *
 * Scripts: only those carrying the nonce, and what they load ('strict-dynamic').
 * No 'unsafe-inline' for scripts, no 'unsafe-eval' outside `next dev`.
 * Styles keep 'unsafe-inline': React style attributes (layout, charts,
 * animations) cannot carry a nonce; CSS cannot run code.
 * connect-src is this origin only: the browser reaches Supabase data through
 * the app's own routes (httpOnly session), never the API gateway directly.
 *
 * Edge-safe: no Node imports.
 */

export function newNonce(): string {
  const bytes = new Uint8Array(16);
  crypto.getRandomValues(bytes);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

export function pageContentSecurityPolicy(nonce: string, options: { development: boolean; https: boolean }): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' 'strict-dynamic'${options.development ? " 'unsafe-eval'" : ""}`,
    "style-src 'self' 'unsafe-inline'",
    // Sourced candidates' LinkedIn photos (see src/lib/candidate-photo.ts).
    "img-src 'self' data: blob: https://media.licdn.com",
    "font-src 'self' data:",
    "media-src 'self' blob:",
    // blob: lets three's GLTFLoader fetch each GLB's own embedded textures.
    `connect-src 'self' blob:${options.development ? " ws: wss:" : ""}`,
    "worker-src 'self' blob:",
    "object-src 'none'",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    ...(options.https ? ["upgrade-insecure-requests"] : []),
  ].join("; ");
}
