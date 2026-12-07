import type { Candidate } from "@/lib/types";
import { applyConfidentiality, hasOutreachPurpose } from "@/lib/confidential";

/** Use the same identity/purpose policy as the candidate list and drawer. */
/** `revealed`: the user's identity reveal rule applies (a paired LinkedIn
 *  extension or "Reveal on open": revealsOnOpen), the caller logs it. */
export function shortlistIdentity(candidate: Candidate, confidentialityMode: boolean, revealed = false) {
  const reveal = hasOutreachPurpose(candidate.stage) || revealed;
  const display = applyConfidentiality(candidate, { confidentialityMode, reveal });
  const visible = !confidentialityMode || reveal;
  const [profileUrl, profileLabel] = !visible ? ["", ""]
    : candidate.linkedinUrl ? [candidate.linkedinUrl, "LinkedIn"]
    : candidate.githubUrl ? [candidate.githubUrl, "GitHub"]
    : candidate.sourceUrl ? [candidate.sourceUrl, "Source profile"]
    : ["", ""];
  return { name: display.name, display, profileUrl, profileLabel };
}
