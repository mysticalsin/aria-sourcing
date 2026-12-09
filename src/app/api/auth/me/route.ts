import { json, sessionClient } from "@/lib/supabase/session-route";
import { getCurrentUser } from "@/lib/supabase/workspace-data";

/* Who is signed in (name, role, job title, photo version), or null. */

export const dynamic = "force-dynamic";

export async function GET() {
  const client = await sessionClient();
  if (!client) return json({ user: null });
  try {
    return json({ user: await getCurrentUser(client) });
  } catch {
    return json({ user: null }, 503);
  }
}
