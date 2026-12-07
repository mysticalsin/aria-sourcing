// A LinkedIn profile kept although its search result does not show the job
// ("Name - Company" pages, lead-relevance.ts) starts its activity text with
// this marker. Such profiles are listed after the confirmed ones, counted
// apart on the run, and can be filtered on the Candidates page.

import type { Candidate } from "@/lib/types";

export const ROLE_TO_VERIFY = "Role to verify";

export function roleToVerify(candidate: Pick<Candidate, "recentActivity">): boolean {
  return candidate.recentActivity.startsWith(ROLE_TO_VERIFY);
}
