import * as React from "react";
import type { PublicSourcingJob } from "@/lib/sourcing/unified-contract";
import { SOURCE_LABELS } from "@/lib/sourcing/unified-contract";

/** The running-search moment, in the login's visual language: a field of
 *  profiles, a violet sweep that keeps crossing it and lights the matches as
 *  it passes. Pure CSS, loops while a step is in flight; reduced motion drops
 *  the sweep and shows the lit field still. The step list below carries the
 *  meaning for assistive technology, so the field itself is decorative. */

const COLS = 34;
const ROWS = 6;
const W = 680;
const H = 120;
const PERIOD = 2.8; // seconds, kept in sync with .sourcing-scan-* in globals.css

type Dot = { x: number; y: number; match: boolean; delay: number };

/** Deterministic pseudo-random, so the field does not reshuffle on re-render. */
function rng(seed: number) {
  return () => {
    seed = (seed * 1664525 + 1013904223) % 4294967296;
    return seed / 4294967296;
  };
}

const DOTS: Dot[] = (() => {
  const random = rng(11);
  const dots: Dot[] = [];
  for (let r = 0; r < ROWS; r++) {
    for (let c = 0; c < COLS; c++) {
      const x = ((c + 0.5) / COLS) * W + (random() - 0.5) * 10;
      const y = ((r + 0.5) / ROWS) * H + (random() - 0.5) * 10;
      // The sweep band (20% wide) travels from -20% to 100% over PERIOD:
      // its centre crosses x at (x/W + 0.1) / 1.2 of the period.
      dots.push({ x, y, match: random() < 0.09, delay: (PERIOD * (x / W + 0.1)) / 1.2 });
    }
  }
  return dots;
})();

/** Re-renders every `ms` while mounted. */
function useNow(ms = 1000): number {
  const [now, setNow] = React.useState(() => Date.now());
  React.useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), ms);
    return () => clearInterval(timer);
  }, [ms]);
  return now;
}

function elapsedLabel(ms: number): string {
  const s = Math.max(0, Math.round(ms / 1000));
  return s < 60 ? `${s} s` : `${Math.floor(s / 60)} min ${String(s % 60).padStart(2, "0")} s`;
}

/** The full reads of the scan's profiles by the user's extension. */
export interface ScanReads {
  done: number;
  failed: number;
  total: number;
  waiting: number;
  /** Who is being read now. */
  currentName?: string;
  online?: boolean;
  signedOut?: boolean;
}

export type ScanPhase = "starting" | "searching" | "checking" | "reading" | "waitingExtension";

/** Words for each phase, in the manner of a thinking assistant: they
 *  change every few seconds while the work goes on (owner 2026-12-07). */
export const PHASE_VERBS: Record<ScanPhase, string[]> = {
  starting: ["Warming up", "Lining up the searches", "Reading the brief"],
  searching: ["Combing LinkedIn", "Scouting", "Casting the net", "Sifting results", "Following leads", "Knocking on profiles"],
  checking: ["Cross-checking roles", "Weighing experience", "Placing people on the map", "Matching skills", "Shortlisting"],
  reading: ["Reading profiles", "Tracing careers", "Unrolling work histories", "Counting the years", "Taking notes"],
  waitingExtension: ["Waiting for your LinkedIn extension"],
};

/** The phase of a scan: its live search progress, then the full reads. */
export function scanPhase(step: PublicSourcingJob["steps"][number] | undefined, reads: ScanReads | null): ScanPhase {
  if (step) {
    const p = step.progress;
    if (!p || p.searches === 0) return "starting";
    return p.planned > 0 && p.searches < p.planned ? "searching" : "checking";
  }
  if (reads && reads.waiting > 0 && (!reads.online || reads.signedOut)) return "waitingExtension";
  return "reading";
}

/** One bar for the whole scan: the searches (to 60 % when profiles will be
 *  read in full, else to 95 %), then the reads. */
export function scanFraction(step: PublicSourcingJob["steps"][number] | undefined, reads: ScanReads | null, readsExpected: boolean): number {
  const searchShare = readsExpected ? 0.6 : 0.95;
  if (step) {
    const p = step.progress;
    if (!p || p.planned === 0) return 0.03;
    return Math.min(searchShare, searchShare * ((p.searches + (p.searches >= p.planned ? 0.5 : 0)) / (p.planned + 1)) + 0.03);
  }
  if (!reads || reads.total === 0) return searchShare;
  return Math.min(0.99, searchShare + (1 - searchShare) * ((reads.done + reads.failed) / reads.total));
}

const SPINNER = ["·", "✢", "✳", "✶", "✻", "✽", "✻", "✶", "✳", "✢"];

/** The thinking glyph: it turns while the scan works, still under reduced motion. */
function Spinner() {
  const now = useNow(120);
  return <>
    <span aria-hidden className="inline-block w-4 text-center text-mantu-yellow motion-reduce:hidden">{SPINNER[Math.floor(now / 120) % SPINNER.length]}</span>
    <span aria-hidden className="hidden w-4 text-center text-mantu-yellow motion-reduce:inline-block">✻</span>
  </>;
}

export function SourcingScan({ job, reads = null, readsExpected = false }: { job: PublicSourcingJob; reads?: ScanReads | null; readsExpected?: boolean }) {
  const now = useNow();
  const step = job.steps.find((s) => ["queued", "starting", "running"].includes(s.status));
  if (!step && !(reads && reads.waiting > 0)) return null;
  const web = job.steps.find((s) => s.source === "WebSearch");
  const p = (step ?? web)?.progress ?? null;
  const phase = scanPhase(step, reads);
  const verbs = PHASE_VERBS[phase];
  const verb = verbs[Math.floor(now / 2600) % verbs.length];
  const startedAt = p ? Date.parse(p.startedAt) : Date.parse(job.createdAt);
  const details: string[] = [elapsedLabel(now - startedAt)];
  if (phase === "searching" || phase === "checking") {
    if (p && p.planned > 0) details.push(phase === "searching" ? `search ${p.searches} of ${p.planned}` : `${p.planned} searches done`);
    details.push(`${p?.seen ?? 0} profiles seen`);
  } else if (phase === "reading" || phase === "waitingExtension") {
    if (reads) details.push(`${reads.done} of ${reads.total} profiles read in full`);
    if (phase === "reading") details.push("about 15-20 s each");
  }
  const lead = phase === "reading" && reads?.currentName ? `Reading ${reads.currentName}'s profile` : verb;
  const hint = phase === "waitingExtension"
    ? (reads?.signedOut ? "LinkedIn is signed out in Chrome: sign in to go on." : "Open Chrome with LinkedIn signed in: the reads go on there.")
    : phase === "reading" ? "Each profile is read in full with your LinkedIn: every job with its dates, the place, the photo, then scored again."
      : "The profiles are saved when the searches end.";
  const fraction = scanFraction(step, reads, readsExpected);
  return (
    <div className="relative overflow-hidden rounded-2xl bg-ink text-paper animate-fade-in" data-sourcing-scan data-phase={phase}>
      <svg viewBox={`0 0 ${W} ${H}`} preserveAspectRatio="xMidYMid slice" className="block h-28 w-full" aria-hidden>
        {DOTS.map((d, i) => d.match
          ? <circle key={i} cx={d.x} cy={d.y} r={3.2} className="sourcing-scan-match" style={{ animationDelay: `${d.delay.toFixed(2)}s` }} />
          : <circle key={i} cx={d.x} cy={d.y} r={1.6} className="fill-paper/20" />)}
      </svg>
      <div className="sourcing-scan-sweep pointer-events-none absolute inset-0" aria-hidden>
        <div className="h-full w-1/5 bg-gradient-to-r from-transparent via-violet/30 to-transparent" />
      </div>
      <div className="absolute inset-x-0 bottom-0 bg-gradient-to-t from-ink via-ink/85 to-transparent px-4 pb-3 pt-10 text-sm">
        <p className="flex min-w-0 items-baseline gap-2 font-mono" aria-live="polite">
          <Spinner />
          <span className="truncate font-semibold text-paper">{lead}…</span>
          <span className="shrink-0 tabular-nums text-paper/60">({details.join(" · ")})</span>
        </p>
        <div className="mt-2 h-1.5 overflow-hidden rounded-full bg-paper/15" role="progressbar" aria-label="Scan progress" aria-valuemin={0} aria-valuemax={100} aria-valuenow={Math.round(fraction * 100)}>
          <div className="relative h-full overflow-hidden rounded-full bg-gradient-to-r from-violet via-electric to-mantu-yellow transition-[width] duration-700 ease-out" style={{ width: `${Math.round(fraction * 100)}%` }}>
            <div className="sourcing-scan-shimmer absolute inset-0 motion-reduce:hidden" aria-hidden />
          </div>
        </div>
        <p className="mt-1 text-xs text-paper/60">{hint}</p>
      </div>
    </div>
  );
}
