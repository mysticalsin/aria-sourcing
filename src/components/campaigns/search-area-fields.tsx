"use client";

import * as React from "react";
import { Field, Input, Select } from "@/components/ui";
import { defaultRadiusKm, geoTargetForJob, WHOLE_COUNTRY } from "@/lib/geo/target";
import type { JobAnalysis } from "@/lib/types";

type AreaFields = Pick<JobAnalysis, "location" | "locationType" | "regions" | "searchRadiusKm">;

const RADIUS_CHOICES = [25, 50, 100, 200];

/**
 * Where the person will work and how far around it sourcing searches. The
 * line under the fields says the area ARIA will actually use, or that it does
 * not recognise the place (then results can come from any country).
 */
export function SearchAreaFields({ job, onChange, idPrefix }: {
  job: AreaFields;
  onChange: (patch: Partial<Pick<JobAnalysis, "location" | "searchRadiusKm">>) => void;
  idPrefix: string;
}) {
  const target = geoTargetForJob(job);
  const location = (job.location ?? "").trim();
  const remote = job.locationType === "Remote";
  const radiusValue = job.searchRadiusKm === null || job.searchRadiusKm === undefined ? "" : String(job.searchRadiusKm);
  return (
    <div className="space-y-2">
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2">
        <Field label="Workplace (city or area)" htmlFor={`${idPrefix}-location`} hint="As in the brief: Paris, Lyon, Île-de-France, Belgique">
          <Input
            id={`${idPrefix}-location`}
            value={job.location ?? ""}
            maxLength={120}
            placeholder="e.g. Paris"
            onChange={(e) => onChange({ location: e.target.value })}
          />
        </Field>
        <Field label="Search around it" htmlFor={`${idPrefix}-radius`}>
          <Select
            id={`${idPrefix}-radius`}
            value={radiusValue}
            disabled={remote}
            onChange={(e) => onChange({ searchRadiusKm: e.target.value === "" ? null : Number(e.target.value) })}
            options={[
              { value: "", label: remote ? "Remote: the whole country" : `Default for ${job.locationType === "On-site" ? "on-site" : "this work mode"} (${defaultRadiusKm(job.locationType)} km)` },
              ...RADIUS_CHOICES.map((km) => ({ value: String(km), label: `${km} km` })),
              { value: String(WHOLE_COUNTRY), label: "The whole country" },
            ]}
          />
        </Field>
      </div>
      <p className={`text-xs ${target || !location ? "text-muted" : "text-warning"}`} data-search-area>
        {target
          ? <>Sourcing searches <span className="font-semibold text-ink-soft">{target.label}</span>. Profiles shown elsewhere are left out.</>
          : location
            ? `ARIA does not recognise "${location}" as a place: write a city, a region or a country, or results can come from any country.`
            : "No workplace: LinkedIn results can come from any country."}
      </p>
    </div>
  );
}
