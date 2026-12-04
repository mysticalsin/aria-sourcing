"use client";

import * as React from "react";
import Link from "next/link";
import { ExternalLink, Link2, Unlink } from "lucide-react";
import { Button, useToast } from "@/components/ui";
import { can } from "@/lib/rbac";
import { useCampaigns, useRole } from "@/lib/store";
import { jsonBody, odooApi, type OdooJobLink } from "./api";
import { OdooJobPicker } from "./odoo-job-picker";
import { notifyOdooChanged } from "./use-odoo";

/**
 * Settings > Odoo: which campaign feeds which Odoo job position. Linking lives
 * here (and in "Import from Odoo" when a campaign is created), so a campaign
 * that is not linked shows nothing about Odoo.
 */
export function OdooCampaignLinks() {
  const campaigns = useCampaigns();
  const role = useRole();
  const canLink = can(role, "source");
  const { toast } = useToast();
  const [links, setLinks] = React.useState<OdooJobLink[] | null>(null);
  const [picking, setPicking] = React.useState<string | null>(null);
  const [busy, setBusy] = React.useState(false);

  const load = React.useCallback(async () => {
    const res = await odooApi<{ links: OdooJobLink[] }>("/links");
    setLinks(res.ok ? res.data.links : []);
  }, []);
  React.useEffect(() => { void load(); }, [load]);

  async function link(campaignId: string, jobId: number) {
    setBusy(true);
    const res = await odooApi<{ link: OdooJobLink }>("/links", jsonBody("POST", { campaignId, jobId }));
    setBusy(false);
    if (!res.ok) {
      toast({ title: "Not linked", description: res.error, variant: "error" });
      return;
    }
    setPicking(null);
    notifyOdooChanged();
    await load();
    toast({ title: "Linked to Odoo", description: `Candidates you send to Odoo from this campaign land on “${res.data.link.jobName}”.`, variant: "success" });
  }

  async function unlink(campaignId: string) {
    setBusy(true);
    const res = await odooApi<Record<string, never>>("/links", jsonBody("DELETE", { campaignId }));
    setBusy(false);
    if (!res.ok) {
      toast({ title: "Not unlinked", description: res.error, variant: "error" });
      return;
    }
    notifyOdooChanged();
    await load();
    toast({ title: "Unlinked from Odoo", description: "Applicants already in Odoo stay there. The campaign no longer shows Odoo.", variant: "info" });
  }

  const active = campaigns.filter((c) => c.status !== "Filled");
  const byCampaign = new Map((links ?? []).map((l) => [l.campaignId, l]));
  return (
    <div className="space-y-3" data-odoo-campaign-links>
      <p className="text-xs font-semibold uppercase tracking-wide text-ink-soft">Campaigns linked to Odoo</p>
      <p className="text-xs text-muted">
        Only a linked campaign shows Odoo: its job position, the candidates in Odoo and the &quot;Send to Odoo&quot; button on each candidate.
      </p>
      {links === null ? (
        <p className="text-xs text-muted">Loading the links…</p>
      ) : active.length === 0 ? (
        <p className="text-xs text-muted">No campaign yet.</p>
      ) : (
        <ul className="divide-y divide-line rounded-2xl border border-line">
          {active.map((campaign) => {
            const current = byCampaign.get(campaign.id);
            return (
              <li key={campaign.id} className="flex flex-col gap-2 p-3.5 sm:flex-row sm:items-center sm:justify-between">
                <div className="min-w-0">
                  <Link href={`/campaigns/${campaign.id}`} className="text-sm font-semibold text-ink hover:underline">{campaign.title}</Link>
                  <p className="text-xs text-muted">
                    {current ? (
                      current.url ? (
                        <a href={current.url} target="_blank" rel="noreferrer" className="inline-flex items-center gap-1 text-electric hover:underline">
                          {current.jobName ?? `Job #${current.jobId}`}
                          <ExternalLink className="h-3 w-3" aria-hidden />
                        </a>
                      ) : (current.jobName ?? `Job #${current.jobId}`)
                    ) : "Not linked"}
                  </p>
                </div>
                {canLink && (
                  <div className="flex gap-2">
                    <Button variant="subtle" size="sm" leftIcon={<Link2 className="h-4 w-4" />} disabled={busy} onClick={() => setPicking(campaign.id)}>
                      {current ? "Change job" : "Link"}
                    </Button>
                    {current && (
                      <Button variant="ghost" size="sm" leftIcon={<Unlink className="h-4 w-4" />} disabled={busy} onClick={() => void unlink(campaign.id)}>
                        Unlink
                      </Button>
                    )}
                  </div>
                )}
              </li>
            );
          })}
        </ul>
      )}
      <OdooJobPicker
        open={picking !== null}
        onClose={() => setPicking(null)}
        onPick={(job) => (picking ? link(picking, job.id) : undefined)}
        busy={busy}
        title="Link this campaign to an Odoo job position"
        description="Candidates you send to Odoo from this campaign become applicants on this job. Candidates already in Odoo stay where they are."
        confirmLabel="Link"
      />
    </div>
  );
}
