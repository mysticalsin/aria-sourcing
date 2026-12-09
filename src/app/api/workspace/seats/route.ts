import { json, sessionClient } from "@/lib/supabase/session-route";
import { loadRemoteAgentSeats } from "@/lib/supabase/workspace-data";

/* The workspace's mailbox seats (agent_seats), read with the caller's session. */

export const dynamic = "force-dynamic";

export async function GET() {
  const client = await sessionClient();
  if (!client) return json({ status: "unavailable", dependency: "agent_seats" });
  return json(await loadRemoteAgentSeats(client));
}
