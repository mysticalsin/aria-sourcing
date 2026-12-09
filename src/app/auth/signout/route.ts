import { NextResponse, type NextRequest } from "next/server";
import { redirectOrigin } from "@/lib/server/public-url";
import { getServerSupabase } from "@/lib/supabase/server";
import { ALLOWED_EMAIL_DOMAIN, DEMO_COOKIE_NAME } from "@/lib/supabase/config";

/** A request another site started (link, image, form): `Sec-Fetch-Site` says
 *  so. Browsers that do not send the header are treated as same-origin. */
function startedElsewhere(req: NextRequest): boolean {
  const site = req.headers.get("sec-fetch-site");
  return site !== null && site !== "same-origin" && site !== "none";
}

function offDomain(email: string | undefined): boolean {
  if (!ALLOWED_EMAIL_DOMAIN) return false;
  return !(email ?? "").toLowerCase().endsWith(`@${ALLOWED_EMAIL_DOMAIN.toLowerCase()}`);
}

async function handle(req: NextRequest) {
  const origin = redirectOrigin(req.url);
  const supabase = await getServerSupabase();
  // Logout CSRF: another site must not be able to sign someone out with a link
  // or an <img>. The one cross-site sign-out kept is the proxy's off-domain
  // redirect (src/proxy.ts), whose session is not authorized anyway; refusing
  // it would loop between / and this route.
  if (startedElsewhere(req)) {
    const user = supabase ? (await supabase.auth.getUser()).data.user : null;
    if (!user || !offDomain(user.email)) return NextResponse.redirect(new URL("/", origin), 303);
  }
  // "Sign out everywhere" (My account): every session of the account, POST only.
  const everywhere = req.method === "POST" && req.nextUrl.searchParams.get("scope") === "global";
  if (supabase) await supabase.auth.signOut(everywhere ? { scope: "global" } : undefined);
  const res = NextResponse.redirect(new URL("/login", origin), 303);
  // Clear the open-demo session cookie too, so logout truly returns to the login gate.
  res.cookies.set(DEMO_COOKIE_NAME, "", { path: "/", maxAge: 0 });
  return res;
}

export const GET = handle;
export const POST = handle;
