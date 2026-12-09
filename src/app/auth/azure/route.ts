import { NextResponse, type NextRequest } from "next/server";
import { azureLoginEnabled } from "@/lib/supabase/config";
import { getServerSupabase } from "@/lib/supabase/server";
import { redirectOrigin } from "@/lib/server/public-url";
import { sameOriginPath } from "@/lib/safe-redirect";

/**
 * Start a Microsoft (Entra ID) sign-in from the server: the PKCE verifier is
 * stored in an httpOnly cookie, then /auth/callback exchanges the code
 * server-side. The browser never handles a token.
 */

export const dynamic = "force-dynamic";

export async function GET(req: NextRequest) {
  const origin = redirectOrigin(req.url);
  const supabase = azureLoginEnabled ? await getServerSupabase() : null;
  if (!supabase) return NextResponse.redirect(new URL("/login", origin), 303);
  const after = sameOriginPath(req.nextUrl.searchParams.get("redirect") ?? "/", origin);
  const { data, error } = await supabase.auth.signInWithOAuth({
    provider: "azure",
    options: {
      scopes: "openid email profile offline_access",
      redirectTo: `${origin}/auth/callback?redirect=${encodeURIComponent(after)}`,
      skipBrowserRedirect: true,
    },
  });
  if (error || !data?.url) {
    const fail = new URL("/login", origin);
    fail.searchParams.set("error", "Microsoft sign-in is unavailable right now.");
    return NextResponse.redirect(fail, 303);
  }
  // The server talks to GoTrue on the internal address (SUPABASE_URL); the
  // browser opens /auth/v1/authorize on the public API origin.
  const authorize = new URL(data.url);
  const publicApi = new URL(process.env.NEXT_PUBLIC_SUPABASE_URL || authorize.origin);
  authorize.protocol = publicApi.protocol;
  authorize.host = publicApi.host;
  return NextResponse.redirect(authorize, 303);
}
