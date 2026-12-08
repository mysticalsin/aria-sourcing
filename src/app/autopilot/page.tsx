"use client";

import { PageHeader, HydrationGate } from "@/components/app/page-header";
import { AutopilotDashboard } from "@/components/agents/autopilot-dashboard";
import { useHydrated } from "@/lib/store";

export default function AutopilotPage() {
  const hydrated = useHydrated();
  return (
    <div>
      <PageHeader
        eyebrow="Recruit"
        title="Autopilot"
        description="ARIA keeps your campaigns moving while you work on something else: on a schedule it searches for new candidates, reads their LinkedIn profiles, picks the best and prepares their first message. You start the day with candidates and messages ready to approve."
      />
      <HydrationGate hydrated={hydrated} fallback={<div className="skeleton h-72 rounded-3xl" />}>
        <AutopilotDashboard />
      </HydrationGate>
    </div>
  );
}
