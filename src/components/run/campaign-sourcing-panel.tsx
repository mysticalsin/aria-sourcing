"use client";

import * as React from "react";
import Link from "next/link";
import { Button, Card, CardBody, Field, Input } from "@/components/ui";
import { useCampaign, useCampaignCandidates, useRole, useWorkspaceStatus, useSettings } from "@/lib/store";
import { can } from "@/lib/rbac";
import { evaluateNeedReadiness } from "@/lib/needs/readiness";
import { campaignAllowsLiveSourcing } from "@/lib/sourcing/campaign-lifecycle";
import { shortlistIdentity } from "@/lib/sourcing/shortlist-preview";
import { GITHUB_MAX_LIMIT, SOURCE_LABELS, webSearchBudget, type PublicSourcingJob, type SourceChoice } from "@/lib/sourcing/unified-contract";
import { defaultWebSearchQuery, linkedInSearchPlan, previousWebSearchRuns } from "@/lib/sourcing/linkedin-search-plan";
import { geoTargetForJob } from "@/lib/geo/target";
import { stackOverflowQuery } from "@/lib/sourcing/stack-overflow-tags";
import type { Candidate } from "@/lib/types";
import { Linkedin } from "lucide-react";
import { CandidateAvatar } from "@/components/candidates/candidate-avatar";
import { SourcingScan } from "@/components/run/sourcing-scan";

const activeStep = (job: PublicSourcingJob) => job.steps.find((s) => ["queued", "starting", "running"].includes(s.status));
const labels = { queued: "Waiting", starting: "Searching", running: "Searching", completed: "Complete", failed: "Failed", uncertain: "Needs review" };

export function CampaignSourcingPanel({ campaignId, open, onClose, onCandidates, onCandidate, onEditBrief }: {
  campaignId: string; open: boolean; onClose: () => void; onCandidates: () => void; onCandidate: (candidate: Candidate) => void;
  /** Opens the brief editor (work place, search radius, title variants). */
  onEditBrief?: () => void;
}) {
  const campaign = useCampaign(campaignId);
  const candidates = useCampaignCandidates(campaignId);
  const role = useRole();
  const settings = useSettings();
  const idBase = React.useId();
  const { retryWorkspace, flushWorkspace, workspaceStatus } = useWorkspaceStatus();
  const [runs, setRuns] = React.useState<PublicSourcingJob[]>([]);
  const [loaded, setLoaded] = React.useState(false);
  const [error, setError] = React.useState("");
  const [paused, setPaused] = React.useState(false);
  const [busy, setBusy] = React.useState(false);
  const inFlight = React.useRef(false);
  const launchKey = React.useRef<string | null>(null);
  const restoredPlan = React.useRef(false);
  // Web search spends the workspace's Anthropic key, the one linked in AI & Models.
  const hasAnthropic = settings.llmProviders.some((p) => p.enabled && p.kind === "Anthropic" && Boolean(p.apiKeyId));
  const [web, setWeb] = React.useState(hasAnthropic);
  const [github, setGithub] = React.useState(false);
  // A plain search phrase from the current brief (title, skill, place); the
  // LinkedIn Recruiter boolean stays on the campaign page to copy.
  const defaultLinkedinQuery = () => (campaign ? defaultWebSearchQuery(campaign.jobAnalysis) || campaign.jobAnalysis.title : "");
  const oldBoolean = React.useRef(campaign?.sourcingStrategy.linkedinBoolean);
  oldBoolean.current = campaign?.sourcingStrategy.linkedinBoolean;
  const [webQuery, setWebQuery] = React.useState(defaultLinkedinQuery);
  const [githubQuery, setGithubQuery] = React.useState(campaign?.sourcingStrategy.githubQueries[0]?.query ?? "");
  const [stack, setStack] = React.useState(false);
  const [stackQuery, setStackQuery] = React.useState(() => stackOverflowQuery(campaign?.jobAnalysis.requiredSkills ?? []));
  const [limit, setLimit] = React.useState(6);
  // Full profile reads by the user's LinkedIn extension after the scan
  // (owner 2026-12-07). Offered when the extension is paired.
  const [fullReads, setFullReads] = React.useState<FullReadStatus | null>(null);
  const [readFull, setReadFull] = React.useState(true);
  const [readsTick, setReadsTick] = React.useState(0);
  const readsWaiting = (fullReads?.counts?.queued ?? 0) + (fullReads?.counts?.reading ?? 0) > 0;
  React.useEffect(() => {
    let stop = false;
    const load = async () => {
      try {
        const response = await fetch(`/api/linkedin/profile-reads?campaignId=${encodeURIComponent(campaignId)}`, { cache: "no-store" });
        const body = response.ok ? await response.json() : null;
        if (!stop) setFullReads(body?.ok ? body as FullReadStatus : null);
      } catch {
        if (!stop) setFullReads(null);
      }
    };
    void load();
    // Every 10 s while reads wait (one goes every 15-20 s), else every 30 s.
    const timer = setInterval(() => void load(), readsWaiting ? 10_000 : 30_000);
    return () => { stop = true; clearInterval(timer); };
  }, [campaignId, readsTick, readsWaiting]);
  const [queueing, setQueueing] = React.useState(false);
  const [queueNote, setQueueNote] = React.useState("");
  async function readCampaignInFull() {
    setQueueing(true); setQueueNote("");
    try {
      const response = await fetch("/api/linkedin/profile-reads", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ campaignId }) });
      const body = await response.json();
      if (!response.ok || !body.ok) throw new Error(body.error || "The reads could not be queued.");
      setQueueNote(body.queued ? `${body.queued} ${body.queued === 1 ? "profile" : "profiles"} queued for your extension.` : "Every profile of this campaign is already read or waiting.");
      setReadsTick((t) => t + 1);
    } catch (err) { setQueueNote(err instanceof Error ? err.message : "The reads could not be queued."); }
    finally { setQueueing(false); }
  }
  const current = runs.find((r) => r.status === "active") ?? runs[0];
  const enabled = can(role, "source") && workspaceStatus.phase === "ready";
  const liveRef = React.useRef(true);
  React.useEffect(() => { liveRef.current = true; return () => { liveRef.current = false; }; }, []);

  const load = React.useCallback(async () => {
    try {
      const response = await fetch(`/api/source/campaign?campaignId=${encodeURIComponent(campaignId)}`, { cache: "no-store" });
      const body = await response.json();
      if (!response.ok || !body.ok || !Array.isArray(body.runs)) throw new Error(body.error || "Sourcing history unavailable.");
      if (liveRef.current) {
        setRuns(body.runs); setLoaded(true); setError("");
        if (!restoredPlan.current && body.runs[0]) {
          const previous = body.runs[0] as PublicSourcingJob;
          const ws = previous.steps.find((s) => s.source === "WebSearch");
          const gh = previous.steps.find((s) => s.source === "GitHub");
          const so = previous.steps.find((s) => s.source === "StackOverflow");
          setWeb(Boolean(ws)); setGithub(Boolean(gh)); setStack(Boolean(so));
          if (so) setStackQuery(so.query);
          // An earlier run's own query is kept, unless it was the old boolean default.
          if (ws && ws.query !== oldBoolean.current) setWebQuery(ws.query);
          if (gh) setGithubQuery(gh.query);
          setLimit(previous.steps[0].limit);
        }
        restoredPlan.current = true;
      }
    } catch (err) { if (liveRef.current) { setError(err instanceof Error ? err.message : "Sourcing history unavailable."); setPaused(true); } }
  }, [campaignId]);
  React.useEffect(() => { if (enabled) void load(); }, [enabled, load]);

  const mutate = React.useCallback(async (payload: object) => {
    const response = await fetch("/api/source/campaign", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify(payload) });
    const body = await response.json();
    if (!response.ok || !body.ok || !body.run) throw new Error(body.error || "Sourcing paused. Resume the saved run.");
    const run = body.run as PublicSourcingJob;
    if (liveRef.current) setRuns((prev) => [run, ...prev.filter((r) => r.id !== run.id)]);
    return run;
  }, []);

  React.useEffect(() => {
    if (!enabled || busy || paused || !current || current.status !== "active" || !current.canAdvance || inFlight.current) return;
    const timer = setTimeout(async () => {
      if (inFlight.current) return;
      inFlight.current = true; setBusy(true);
      try {
        const updated = await mutate({ action: "advance", runId: current.id });
        if (updated.status !== "active") {
          // Server committed results before reporting completion. Hydrate the
          // shared store from that version; never replay a client-side append.
          await retryWorkspace();
        } else if (activeStep(updated)?.error) setPaused(true);
      } catch (err) { setError(err instanceof Error ? err.message : "Sourcing paused."); setPaused(true); }
      finally { inFlight.current = false; if (liveRef.current) setBusy(false); }
    }, 4_000);
    return () => clearTimeout(timer);
  }, [current, enabled, busy, mutate, paused, retryWorkspace]);

  // While an advance call runs (a web search takes minutes), read the saved
  // run every 3 s so the step's live progress shows (owner 2026-12-07).
  const currentId = current?.id;
  const currentActive = current?.status === "active";
  React.useEffect(() => {
    if (!busy || !currentId || !currentActive) return;
    const timer = setInterval(async () => {
      try {
        const response = await fetch(`/api/source/campaign?campaignId=${encodeURIComponent(campaignId)}`, { cache: "no-store" });
        const body = await response.json();
        if (!response.ok || !body.ok || !Array.isArray(body.runs) || !liveRef.current) return;
        const fresh = (body.runs as PublicSourcingJob[]).find((r) => r.id === currentId);
        if (fresh && fresh.status === "active") setRuns((prev) => prev.map((r) => (r.id === fresh.id ? fresh : r)));
      } catch {
        // the advance call itself reports errors
      }
    }, 3_000);
    return () => clearInterval(timer);
  }, [busy, currentId, currentActive, campaignId]);

  async function start() {
    if (inFlight.current || !enabled) return;
    inFlight.current = true; setBusy(true); setError("");
    try {
      // Persist the reviewed brief before the server resolves it. A conflict
      // reloads the shared version and requires a fresh operator review.
      if (!(await flushWorkspace())) throw new Error("The workspace is saving or changed. Review the current brief and try again.");
      const sources: SourceChoice[] = [];
      if (web) sources.push({ source: "WebSearch", query: webQuery.trim(), limit, ...(fullReads?.paired && readFull ? { readFullProfiles: true } : {}) });
      if (github) sources.push({ source: "GitHub", query: githubQuery.trim(), limit });
      if (stack) sources.push({ source: "StackOverflow", query: stackQuery.trim(), limit });
      launchKey.current ??= crypto.randomUUID();
      await mutate({ action: "start", campaignId, sources, requestKey: launchKey.current });
      launchKey.current = null; setPaused(false); onClose();
    } catch (err) { setError(err instanceof Error ? err.message : "Sourcing could not start."); setPaused(true); }
    finally { inFlight.current = false; if (liveRef.current) setBusy(false); }
  }
  async function close() {
    if (inFlight.current || !current) return;
    inFlight.current = true; setBusy(true);
    try { await mutate({ action: "close", runId: current.id }); setPaused(false); setError(""); await retryWorkspace(); }
    catch (err) { setError(err instanceof Error ? err.message : "Run could not be closed."); }
    finally { inFlight.current = false; if (liveRef.current) setBusy(false); }
  }
  if (!enabled || !campaign) return null;
  const area = geoTargetForJob(campaign.jobAnalysis);
  const plan = webQuery.trim()
    ? linkedInSearchPlan({ reviewedQuery: webQuery, jd: campaign.jobAnalysis, budget: webSearchBudget(limit) + 3, offset: previousWebSearchRuns(candidates, campaignId) })
    : null;
  const showForm = open || (loaded && !current);
  const campaignReady = campaignAllowsLiveSourcing(campaign.status) && evaluateNeedReadiness(campaign.jobAnalysis).ready;
  const active = current?.status === "active";
  const newCandidates = current ? candidates.filter((c) => c.sourceRunId === current.id).slice(0, 5) : [];
  return <Card className="mb-6" id="campaign-sourcing">
    <CardBody className="space-y-5">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div><h2 className="font-bold text-ink">Find candidates</h2><p className="text-sm text-muted">LinkedIn profiles through web search, GitHub in addition. Review sources and limits before launching.</p></div>
        {current && <span className="text-sm font-semibold">Run {current.status}</span>}
      </div>
      {error && <p role="alert" className="text-sm text-danger">{error}</p>}
      {error && !active && <Button variant="secondary" onClick={() => void retryWorkspace()}>Reload saved searches</Button>}
      {!loaded && <Button variant="secondary" onClick={() => void load()}>Load sourcing history</Button>}
      {showForm && !active && <div className="space-y-4">
        {!campaignReady && <p className="text-sm text-muted">Review the campaign brief and move it to Sourcing or Outreach before launching.</p>}
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />LinkedIn via web search (Claude)</label>
        <div className={`rounded-xl border px-3 py-2 text-sm ${area ? "border-ink/10" : "border-warning/40 bg-warning/5"}`}>
          <span className="font-semibold">Search area: </span>
          {area ? area.label : "none. The brief names no place ARIA recognises, so profiles from any country can come back."}
          {onEditBrief && <>{" "}<button type="button" className="font-semibold text-electric underline" onClick={onEditBrief}>Change in the brief</button></>}
        </div>
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={web} onChange={(e) => setWeb(e.target.checked)} />LinkedIn via web search (Claude)</label>
        {web && <><Field label="Reviewed search (made first)" htmlFor={`${idBase}-web`}><Input id={`${idBase}-web`} value={webQuery} maxLength={256} onChange={(e) => setWebQuery(e.target.value)} /></Field>
          {!hasAnthropic && <p className="text-sm text-muted">Add an Anthropic key in <Link className="underline" href="/settings">Settings → AI &amp; Models</Link>, or deselect web search.</p>}
          {plan && <details className="text-sm"><summary className="cursor-pointer font-semibold">Planned searches ({plan.searches.length + plan.jobSeekerSearches.length})</summary>
            <ol className="mt-2 list-decimal space-y-0.5 pl-5 text-xs text-muted">
              {[...plan.searches, ...plan.jobSeekerSearches].map((q) => <li key={q} className="break-words">{q}</li>)}
            </ol>
            <p className="mt-1 text-xs text-muted">The title, the title variants approved on the brief and the key skills, with the place written as LinkedIn members write it. A new run starts on other variants to meet new people.</p>
          </details>}
          {fullReads?.paired && <label className="flex items-start gap-2 text-sm">
            <input type="checkbox" className="mt-1" checked={readFull} onChange={(e) => setReadFull(e.target.checked)} />
            <span><span className="font-semibold">Then read each profile in full with my LinkedIn</span> (extension): every job with its dates, the place, the headline and the skills shown, then the score is updated.
              <span className="block text-xs text-muted">About 15-20 seconds a profile while Chrome is open, up to {fullReads.dailyCap} profile views a day. Each read is a visit of the profile from your LinkedIn account.</span></span>
          </label>}
          <p className="text-xs text-muted">Claude searches public LinkedIn profiles indexed by a search engine, local results first. Profiles whose headline does not show the role (recruiters, students, other jobs) and profiles located outside the search area are left out, with the reason below; people looking for a job come first. No LinkedIn login. You get name, headline and profile link; contact details and experience stay to verify. Uses your Anthropic key: up to {Math.min(16, webSearchBudget(limit) + 5)} searches at $0.01 each, plus the tokens to read them.</p></>}
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={github} onChange={(e) => setGithub(e.target.checked)} />GitHub public profiles</label>
        {github && <Field label="GitHub search" htmlFor={`${idBase}-github`}><Input id={`${idBase}-github`} value={githubQuery} maxLength={256} onChange={(e) => setGithubQuery(e.target.value)} /></Field>}
        <label className="flex items-center gap-2 text-sm font-semibold"><input type="checkbox" checked={stack} onChange={(e) => setStack(e.target.checked)} />Stack Overflow top answerers (free)</label>
        {stack && <><Field label="Stack Overflow tags (up to 3)" htmlFor={`${idBase}-stack`}><Input id={`${idBase}-stack`} value={stackQuery} maxLength={120} onChange={(e) => setStackQuery(e.target.value)} placeholder="python apache-spark" /></Field>
          <p className="text-xs text-muted">People who answered the most questions on these tags, this month and all time, through the public Stack Exchange API. They have shown the skill in public; their stated location is checked against the search area. No email; profile link only. No AI cost.</p></>}
        <Field label={`Maximum profiles per source (LinkedIn up to 100, GitHub and Stack Overflow up to ${GITHUB_MAX_LIMIT})`} htmlFor={`${idBase}-limit`}><Input id={`${idBase}-limit`} type="number" min={1} max={100} value={limit} onChange={(e) => setLimit(Number(e.target.value))} /></Field>
        <p className="text-sm text-muted">Up to {(web ? limit : 0) + (github ? Math.min(limit, GITHUB_MAX_LIMIT) : 0) + (stack ? Math.min(limit, GITHUB_MAX_LIMIT) : 0)} profiles. Duplicates and exclusions can reduce your shortlist.{web ? "" : " No model is required."}</p>
        <Button onClick={() => void start()} loading={busy} disabled={busy || !campaignReady || !loaded || (!web && !github && !stack) || (web && (!hasAnthropic || !webQuery.trim())) || (github && !githubQuery.trim()) || (stack && !stackQuery.trim()) || !Number.isInteger(limit) || limit < 1 || limit > 100}>Start reviewed search</Button>
      </div>}
      {current && <div aria-live="polite" className="space-y-3">
        {active && <SourcingScan job={current} />}
        {current.steps.map((step) => <div key={step.source} className="rounded-xl border border-ink/10 p-3">
          <p className="font-semibold">{SOURCE_LABELS[step.source]} · {labels[step.status]} · limit {step.limit}</p>
          <p className="break-words text-xs text-muted">{step.query}</p>
          <p className="mt-1 text-sm">{step.found} found · {step.added} added{step.toVerify > 0 ? ` (${step.added - step.toVerify} role shown, ${step.toVerify} to verify)` : ""} · {step.duplicates} duplicates{step.refreshed > 0 ? ` (${step.refreshed} completed)` : ""} · {step.excluded} excluded</p>
          {step.exclusions.length > 0 && <details className="mt-1 text-xs text-muted"><summary className="cursor-pointer">Why {step.excluded} {step.excluded === 1 ? "profile was" : "profiles were"} left out</summary>
            <ul className="mt-1 space-y-0.5">{step.exclusions.map((x) => <li key={x.reason}>{x.count} × {x.reason}</li>)}</ul>
            {step.excludedProfiles.length > 0 && current?.id === runs[0]?.id && <div className="mt-2">
              <p className="font-semibold">People left out on this run (shown until the next run)</p>
              <ul className="mt-1 max-h-64 space-y-0.5 overflow-y-auto" data-excluded-profiles>
                {step.excludedProfiles.map((x) => <li key={x.url}>
                  <a className="underline" href={x.url} target="_blank" rel="noreferrer">{x.name || "Profile"}</a> · {x.reason}
                </li>)}
              </ul>
              <p className="mt-1">Wrong exclusion? Add the person with &quot;Add candidate&quot; and their profile link.</p>
            </div>}
          </details>}
          {step.error && <p className="mt-1 text-sm text-danger">{step.error}</p>}
        </div>)}
        {active && <p className="text-xs text-muted">Progress is saved. Returning to this campaign resumes the same run; the next steps wait for your return.</p>}
        {active && current.canClose && <div className="flex gap-2">
          {paused && current.canAdvance && <Button disabled={busy} onClick={() => void retryWorkspace()}>Resume saved run</Button>}
          <Button variant="ghost" disabled={busy} onClick={() => void close()}>Close run</Button>
        </div>}
        {active && !current.canAdvance && <p className="text-sm text-muted">The initiating operator must resume this search. An administrator can close it.</p>}
        {!active && <Button variant="secondary" onClick={onCandidates}>Review saved candidates</Button>}
      </div>}
      {fullReads?.paired && <div className="space-y-2" data-full-read-actions>
        {fullReadTotal(fullReads) > 0 && <FullReadProgress status={fullReads} />}
        <div className="flex flex-wrap items-center gap-3">
          <Button variant="secondary" size="sm" loading={queueing} disabled={queueing} onClick={() => void readCampaignInFull()}>Read this campaign&apos;s profiles in full</Button>
          <p className="text-xs text-muted">{queueNote || "With your LinkedIn extension: every job with its dates, the place, the photo; the scores are updated. Each read is a visit of the profile from your account."}</p>
        </div>
      </div>}
      {newCandidates.length > 0 && <div className="space-y-2"><h3 className="text-sm font-semibold">Shortlist preview</h3>
        {newCandidates.map((c, i) => { const identity = shortlistIdentity(c, settings.confidentialityMode); return <div key={c.id} className="flex items-start gap-3 border-t border-ink/10 pt-2 text-sm animate-fade-in" style={{ animationDelay: `${i * 70}ms` }}>
          <CandidateAvatar candidate={identity.display} size="md" />
          <div className="min-w-0 flex-1"><button type="button" className="font-semibold underline" onClick={() => onCandidate(c)}>{identity.name}</button> · {Math.round(c.matchScore)}/100 · {c.sourcePlatform}
            <p className="text-xs text-muted">{c.techStack.length ? `Observed skills: ${c.techStack.join(", ")}` : "Skills need verification"} · {c.email ? "Review fit and contact permission" : "Find contact details before email outreach"}{c.yearsExperience === null ? " · Experience unknown" : ""}</p></div>
          <div className="flex shrink-0 items-center gap-3">
            {identity.profileUrl && <a className="inline-flex items-center gap-1 underline" href={identity.profileUrl} target="_blank" rel="noreferrer">{identity.profileLabel === "LinkedIn" && <Linkedin className="h-3.5 w-3.5" aria-hidden />}{identity.profileLabel}<span className="sr-only"> profile of {identity.name} (opens in a new tab)</span></a>}
            <button type="button" className="font-semibold text-electric underline" onClick={() => onCandidate(c)}>View details</button>
          </div>
        </div>; })}
      </div>}
      {runs.length > 1 && <details><summary className="cursor-pointer text-sm">Previous searches ({runs.length - 1})</summary>{runs.slice(1).map((r) => <p key={r.id} className="mt-2 text-xs text-muted">{new Date(r.createdAt).toLocaleString()} · {r.status} · {r.steps.map((s) => `${SOURCE_LABELS[s.source]}: ${s.added} added`).join(" / ")}</p>)}</details>}
    </CardBody>
  </Card>;
}

interface FullReadStatus {
  paired: boolean;
  online?: boolean;
  sessionPresent?: boolean;
  dailyCap: number;
  counts: { queued: number; reading: number; done: number; failed: number; skipped: number };
}

const fullReadTotal = (s: FullReadStatus) => Object.values(s.counts ?? {}).reduce((a, b) => a + b, 0);

/** How far the extension is in reading the scan's profiles in full. */
function FullReadProgress({ status }: { status: FullReadStatus }) {
  const { queued, reading, done, failed, skipped } = status.counts;
  const waiting = queued + reading;
  const total = fullReadTotal(status);
  return <div className="rounded-xl border border-ink/10 p-3 text-sm" data-full-reads>
    <p className="font-semibold">Full profiles read with your LinkedIn · {done}/{total - skipped}</p>
    <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-ink/10" aria-hidden><div className="h-full bg-electric transition-[width] duration-500" style={{ width: `${total ? Math.round(((done + failed + skipped) / total) * 100) : 0}%` }} /></div>
    <p className="mt-1 text-xs text-muted">
      {done} read{waiting ? ` · ${waiting} waiting (about 15-20 s each, up to ${status.dailyCap} a day)` : ""}{failed ? ` · ${failed} could not be read` : ""}{skipped ? ` · ${skipped} skipped` : ""}.
      {waiting > 0 && !status.online ? " The extension is offline: open Chrome with LinkedIn signed in to go on." : ""}
      {waiting > 0 && status.online && status.sessionPresent === false ? " LinkedIn is signed out in Chrome: sign in to go on." : ""}
    </p>
  </div>;
}
