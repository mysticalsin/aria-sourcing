import { buildSeedState } from "../src/lib/seed.ts";
import { jsonEqual, mergeWorkspaceStates, onlySelectionChanged } from "../src/lib/workspace-merge.ts";
import type { Candidate, WorkspaceState } from "../src/lib/types.ts";

let pass = 0;
let fail = 0;

function ok(name: string, condition: boolean) {
  if (condition) pass++;
  else {
    fail++;
    console.log("FAIL:", name);
  }
}

/** What a teammate's browser or the server holds: a JSON round-trip of base. */
const roundTrip = <T,>(value: T): T => JSON.parse(JSON.stringify(value)) as T;

const base: WorkspaceState = structuredClone(buildSeedState());
const [first, second, third] = base.candidates;
ok("seed has candidates to edit", Boolean(first && second && third) && base.campaigns.length >= 2);

const setStage = (state: WorkspaceState, id: string, stage: Candidate["stage"]): WorkspaceState => ({
  ...state,
  candidates: state.candidates.map((c) => (c.id === id ? { ...c, stage } : c)),
});

// 1. Two people edit two different candidates at the same time: both edits survive.
{
  const ours = setStage(base, first.id, "Contacted");
  const theirs = setStage(roundTrip(base), second.id, "Interviewed");
  const { state, needsSave, dropped } = mergeWorkspaceStates(base, ours, theirs);
  ok("our edit kept", state.candidates.find((c) => c.id === first.id)?.stage === "Contacted");
  ok("teammate's edit kept", state.candidates.find((c) => c.id === second.id)?.stage === "Interviewed");
  ok("merge with our edit needs a save", needsSave);
  ok("nothing dropped", dropped === 0);
  ok("candidate count unchanged", state.candidates.length === base.candidates.length);
}

// 2. Two people edit different fields of the same candidate: field-level merge.
{
  const ours = { ...base, candidates: base.candidates.map((c) => (c.id === first.id ? { ...c, starRating: "A" as Candidate["starRating"] } : c)) };
  const theirs = roundTrip(base);
  theirs.candidates = theirs.candidates.map((c) => (c.id === first.id ? { ...c, stage: "Replied" as Candidate["stage"] } : c));
  const merged = mergeWorkspaceStates(base, ours, theirs).state.candidates.find((c) => c.id === first.id);
  ok("field-level merge keeps our rating", merged?.starRating === "A");
  ok("field-level merge keeps their stage", merged?.stage === "Replied");
}

// 3. Same field changed on both sides: ours wins (newest action at the keyboard).
{
  const ours = setStage(base, first.id, "Contacted");
  const theirs = setStage(roundTrip(base), first.id, "Rejected");
  const merged = mergeWorkspaceStates(base, ours, theirs).state;
  ok("same-field conflict: ours wins", merged.candidates.find((c) => c.id === first.id)?.stage === "Contacted");
}

// 4. Additions on both sides are all kept; ours stay where they were shown.
{
  const mine = { ...structuredClone(first), id: "cand-ours-new", name: "Ours New" };
  const team = { ...structuredClone(first), id: "cand-theirs-new", name: "Theirs New" };
  const ours = { ...base, candidates: [mine, ...base.candidates] };
  const theirs = roundTrip(base);
  theirs.candidates = [team, ...theirs.candidates];
  const merged = mergeWorkspaceStates(base, ours, theirs).state;
  ok("both additions kept", merged.candidates.length === base.candidates.length + 2);
  ok("our addition stays first", merged.candidates[0]?.id === "cand-ours-new");
  ok("their addition kept", merged.candidates.some((c) => c.id === "cand-theirs-new"));
}

// 5. A teammate deleted a candidate we had edited: deletion wins, counted.
{
  const ours = setStage(base, third.id, "Contacted");
  const theirs = roundTrip(base);
  theirs.candidates = theirs.candidates.filter((c) => c.id !== third.id);
  const result = mergeWorkspaceStates(base, ours, theirs);
  ok("teammate deletion wins over our edit", !result.state.candidates.some((c) => c.id === third.id));
  ok("dropped edit is counted", result.dropped === 1);
}

// 6. We deleted a candidate a teammate did not touch: our deletion is kept.
{
  const ours = { ...base, candidates: base.candidates.filter((c) => c.id !== third.id) };
  const theirs = setStage(roundTrip(base), first.id, "Replied");
  const merged = mergeWorkspaceStates(base, ours, theirs).state;
  ok("our deletion kept", !merged.candidates.some((c) => c.id === third.id));
  ok("their unrelated edit kept", merged.candidates.find((c) => c.id === first.id)?.stage === "Replied");
}

// 7. An erasure tombstone on the server is taken whole, never merged.
{
  const ours = setStage(base, first.id, "Contacted");
  const theirs = roundTrip(base);
  const tombstone = {
    ...theirs.candidates[0]!,
    name: "Erased candidate",
    complianceFlags: { ...theirs.candidates[0]!.complianceFlags, anonymized: true },
  } as Candidate;
  theirs.candidates = [tombstone, ...theirs.candidates.slice(1)];
  ok("fixture: tombstone is the first candidate", theirs.candidates[0]!.id === first.id);
  const merged = mergeWorkspaceStates(base, ours, theirs).state.candidates.find((c) => c.id === first.id);
  ok("tombstone taken byte for byte", merged === tombstone);
}

// 8. Nothing of ours to apply: no save, and theirs comes back as is.
{
  const theirs = setStage(roundTrip(base), first.id, "Replied");
  const result = mergeWorkspaceStates(base, base, theirs);
  ok("no local edit: nothing to save", !result.needsSave);
  ok("no local edit: theirs reference returned", result.state === theirs);
}

// 9. The campaign selection is personal: kept, never a reason to save.
{
  const otherCampaign = base.campaigns.find((c) => c.id !== base.activeCampaignId)!;
  const ours = { ...base, activeCampaignId: otherCampaign.id };
  const theirs = setStage(roundTrip(base), second.id, "Replied");
  const result = mergeWorkspaceStates(base, ours, theirs);
  ok("our campaign selection kept", result.state.activeCampaignId === otherCampaign.id);
  ok("selection alone does not need a save", !result.needsSave);
  ok("selection-only change detected", onlySelectionChanged(base, ours));
  ok("a real edit is not selection-only", !onlySelectionChanged(base, setStage(ours, first.id, "Contacted")));

  const gone = roundTrip(base);
  gone.campaigns = gone.campaigns.filter((c) => c.id !== otherCampaign.id);
  gone.candidates = gone.candidates.filter((c) => c.campaignId !== otherCampaign.id);
  const fallback = mergeWorkspaceStates(base, ours, gone).state;
  ok("a deleted campaign is not kept selected", fallback.activeCampaignId !== otherCampaign.id);
}

// 10. Settings: different keys changed on each side are both kept.
{
  const ours = { ...base, settings: { ...base.settings, dryRunMode: !base.settings.dryRunMode } };
  const theirs = roundTrip(base);
  const theirsKey = Object.keys(theirs.settings).find((key) => typeof (theirs.settings as unknown as Record<string, unknown>)[key] === "string");
  if (theirsKey) (theirs.settings as unknown as Record<string, unknown>)[theirsKey] = "changed-by-teammate";
  const merged = mergeWorkspaceStates(base, ours, theirs).state;
  ok("our setting kept", merged.settings.dryRunMode === !base.settings.dryRunMode);
  ok("their setting kept", !theirsKey || (merged.settings as unknown as Record<string, unknown>)[theirsKey] === "changed-by-teammate");
}

// 11. String sets (tags) merge as sets.
{
  const ours = { ...base, ingestedMessageIds: ["a", "b", "ours"] };
  const b2 = { ...base, ingestedMessageIds: ["a", "b"] };
  const theirs = { ...roundTrip(base), ingestedMessageIds: ["a", "theirs"] };
  const merged = mergeWorkspaceStates(b2, ours, theirs).state.ingestedMessageIds ?? [];
  ok("set merge keeps both additions", merged.includes("ours") && merged.includes("theirs"));
  ok("set merge honours their removal", !merged.includes("b"));
}

// 12. jsonEqual treats an undefined key as absent (JSON round-trip).
ok("undefined key equals absent key", jsonEqual({ a: 1, b: undefined }, { a: 1 }));
ok("different values differ", !jsonEqual({ a: 1 }, { a: 2 }));

// 13. Speed: 3,000 candidates, both sides changed, well under a frame budget x10.
{
  const many = structuredClone(base);
  many.candidates = Array.from({ length: 3000 }, (_, i) => ({ ...structuredClone(first), id: `bulk-${i}` }));
  const ours = setStage(many, "bulk-10", "Contacted");
  const theirs = setStage(roundTrip(many), "bulk-2000", "Replied");
  const started = performance.now();
  const merged = mergeWorkspaceStates(many, ours, theirs).state;
  const elapsed = performance.now() - started;
  ok("bulk merge keeps both edits",
    merged.candidates.find((c) => c.id === "bulk-10")?.stage === "Contacted" &&
    merged.candidates.find((c) => c.id === "bulk-2000")?.stage === "Replied");
  ok(`bulk merge of 3000 candidates under 400 ms (took ${Math.round(elapsed)} ms)`, elapsed < 400);
}

console.log(`RESULT workspace-merge: ${pass} passed, ${fail} failed`);
if (fail > 0) process.exitCode = 1;
