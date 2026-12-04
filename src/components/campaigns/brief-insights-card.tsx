"use client";

import * as React from "react";
import { AlertTriangle, HelpCircle, Lightbulb, X } from "lucide-react";
import { Badge, Button, Card, CardBody, CardHeader, CardTitle, Eyebrow } from "@/components/ui";
import type { BriefInsight, BriefInsightKind } from "@/lib/needs/brief-insights";

const KIND: Record<BriefInsightKind, { label: string; icon: React.ReactNode; tone: "electric" | "warning" | "violet" }> = {
  question: { label: "Question", icon: <HelpCircle className="h-4 w-4" aria-hidden />, tone: "electric" },
  risk: { label: "Risk", icon: <AlertTriangle className="h-4 w-4" aria-hidden />, tone: "warning" },
  suggestion: { label: "Suggestion", icon: <Lightbulb className="h-4 w-4" aria-hidden />, tone: "violet" },
};
const ORDER: BriefInsightKind[] = ["risk", "question", "suggestion"];

/**
 * What ARIA noticed in the brief. Questions are for the hiring manager, risks
 * may make the search fail, suggestions carry a change the person applies
 * with one click, or ignores. Nothing is applied without a click.
 */
export function BriefInsightsCard({ insights, onApply, onDismiss, readOnly = false }: {
  insights: BriefInsight[];
  onApply: (insight: BriefInsight) => void;
  onDismiss: (insight: BriefInsight) => void;
  readOnly?: boolean;
}) {
  if (insights.length === 0) return null;
  const sorted = [...insights].sort((a, b) => ORDER.indexOf(a.kind) - ORDER.indexOf(b.kind));
  return (
    <Card data-brief-insights>
      <CardHeader>
        <Eyebrow>Before sourcing</Eyebrow>
        <CardTitle className="mt-1">ARIA noticed {insights.length === 1 ? "1 thing" : `${insights.length} things`}</CardTitle>
        <p className="mt-1 text-sm text-muted">Nothing changes unless you apply it.</p>
      </CardHeader>
      <CardBody className="pt-0">
        <ul className="flex flex-col gap-2">
          {sorted.map((insight) => {
            const kind = KIND[insight.kind];
            return (
              <li key={insight.id} className="flex items-start gap-3 rounded-2xl border border-line bg-canvas/40 p-3" data-insight-kind={insight.kind}>
                <Badge tone={kind.tone} size="sm" className="mt-0.5 shrink-0 gap-1 px-1.5">
                  {kind.icon}
                  <span className="sr-only">{kind.label}</span>
                </Badge>
                <div className="min-w-0 flex-1 space-y-1.5">
                  <p className="text-sm text-ink">
                    {insight.message}
                    {insight.source === "ai" && <Badge tone="neutral" size="sm" className="ml-1.5 align-middle">AI</Badge>}
                  </p>
                  {insight.quote && <p className="border-l-2 border-line pl-2 text-xs italic text-muted">“{insight.quote}”</p>}
                  {insight.patch && !readOnly && (
                    <Button type="button" size="sm" variant="outline" onClick={() => onApply(insight)}>
                      {insight.applyLabel ?? "Apply"}
                    </Button>
                  )}
                </div>
                {!readOnly && (
                  <button
                    type="button"
                    onClick={() => onDismiss(insight)}
                    aria-label="Ignore this"
                    title="Ignore this"
                    className="shrink-0 rounded-full p-1 text-muted hover:bg-ink/5 hover:text-ink focus-visible:outline focus-visible:outline-2 focus-visible:outline-electric"
                  >
                    <X className="h-4 w-4" />
                  </button>
                )}
              </li>
            );
          })}
        </ul>
      </CardBody>
    </Card>
  );
}

/** Dismissed insight ids for a campaign, kept in this browser only. */
export function useDismissedInsights(scope: string): [Set<string>, (id: string) => void] {
  const storageKey = `aria:brief-insights-dismissed:${scope}`;
  const [dismissed, setDismissed] = React.useState<Set<string>>(() => new Set());
  React.useEffect(() => {
    try {
      const raw = window.localStorage.getItem(storageKey);
      setDismissed(new Set(raw ? (JSON.parse(raw) as string[]) : []));
    } catch {
      setDismissed(new Set());
    }
  }, [storageKey]);
  const dismiss = React.useCallback((id: string) => {
    setDismissed((prev) => {
      const next = new Set(prev).add(id);
      try { window.localStorage.setItem(storageKey, JSON.stringify([...next].slice(-100))); } catch { /* private mode */ }
      return next;
    });
  }, [storageKey]);
  return [dismissed, dismiss];
}
