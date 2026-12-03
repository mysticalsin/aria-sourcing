import { Badge } from "@/components/ui";
import { JOB_SEEKING_LABEL } from "@/lib/sourcing/job-seeking";
import type { Candidate } from "@/lib/types";

/** "Open to work" (green) or "Open to offers" (aqua) when the public profile
 *  says so; the tooltip quotes the words it says it with. Nothing otherwise. */
export function JobSeekingBadge({ candidate }: { candidate: Pick<Candidate, "jobSeeking"> }) {
  const signal = candidate.jobSeeking;
  if (!signal) return null;
  const label = JOB_SEEKING_LABEL[signal.status];
  return (
    <Badge
      tone={signal.status === "seeking" ? "success" : "aqua"}
      size="sm"
      dot
      title={`The public profile says: "${signal.evidence}"`}
    >
      {label}
    </Badge>
  );
}
