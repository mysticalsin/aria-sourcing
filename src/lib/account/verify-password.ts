import { createClient } from "@supabase/supabase-js";
import { SUPABASE_ANON_KEY, SUPABASE_URL } from "@/lib/supabase/config";

/** Is this the person's current password? Asks GoTrue for a session with it
 *  (the public sign-in), then ends that session at once. Kept apart so tests
 *  can replace it. */
export async function verifyCurrentPassword(email: string, password: string): Promise<boolean> {
  const client = createClient(SUPABASE_URL, SUPABASE_ANON_KEY, {
    auth: { persistSession: false, autoRefreshToken: false, detectSessionInUrl: false },
  });
  const { data, error } = await client.auth.signInWithPassword({ email, password });
  if (error || !data.session) return false;
  await client.auth.signOut({ scope: "local" }).catch(() => undefined);
  return true;
}
