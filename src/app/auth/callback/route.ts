import { NextResponse, type NextRequest } from "next/server";
import { redirectOrigin } from "@/lib/server/public-url";
import { getServerSupabase } from "@/lib/supabase/server";

/** Normalize an OAuth continuation to an unambiguous path on this origin.
 * WHATWG treats backslashes as slashes for special schemes, so a string such
 * as `/\\evil.example/path` is effectively protocol-relative. Validate both
 * decoded representations and the URL parser's final origin before redirecting. */
function sameOriginRedirect(raw: string, origin: string): string {
  if (!raw.startsWith("/") || raw.startsWith("//")) return "/";

  let decoded = raw;
  for (let pass = 0; pass < 3; pass += 1) {
    if (decoded.includes("\\") || decoded.startsWith("//")) return "/";
    try {
      const next = decodeURIComponent(decoded);
      if (next === decoded) break;
      decoded = next;
    } catch {
      return "/";
    }
  }

  try {
    const target = new URL(raw, origin);
    if (target.origin !== origin || target.username || target.password) return "/";
    return `${target.pathname}${target.search}${target.hash}`;
  } catch {
    return "/";
  }
}

/** What the sign-in page says when the provider sent an error back instead
 *  of a code. Sign-up is off: someone an admin has not added yet is refused. */
export function oauthErrorMessage(params: URLSearchParams): string | null {
  const error = params.get("error");
  if (!error) return null;
  const detail = `${params.get("error_code") ?? ""} ${params.get("error_description") ?? ""}`;
  if (/signup_disabled|signups? not allowed/i.test(detail)) {
    return "This account is not in ARIA yet. Ask an ARIA admin to add you on the Users page, then use the invitation link.";
  }
  return "Sign-in failed. Please try again.";
}

/** OAuth redirect target. Exchanges the Microsoft auth code for a session cookie. */
export async function GET(req: NextRequest) {
  const url = new URL(req.url);
  const origin = redirectOrigin(req.url);
  const providerError = oauthErrorMessage(url.searchParams);
  if (providerError) {
    const fail = new URL("/login", origin);
    fail.searchParams.set("error", providerError);
    return NextResponse.redirect(fail);
  }
  const code = url.searchParams.get("code");
  // Only allow same-origin relative paths — never an absolute or protocol-relative
  // URL (open-redirect guard).
  const rawRedirect = url.searchParams.get("redirect") || "/";
  const redirect = sameOriginRedirect(rawRedirect, origin);
  const supabase = await getServerSupabase();

  if (code && supabase) {
    const { error } = await supabase.auth.exchangeCodeForSession(code);
    if (error) {
      const fail = new URL("/login", origin);
      fail.searchParams.set("error", "Sign-in failed. Please try again.");
      return NextResponse.redirect(fail);
    }
  }

  return NextResponse.redirect(new URL(redirect, origin));
}
