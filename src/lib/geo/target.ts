// Where a campaign searches, and whether a profile's stated location is in
// that area. Used by sourcing (a profile outside the area is skipped with a
// reason) and by scoring (location criterion).
//
// The area comes from the brief: its location ("Paris", "Lyon, France",
// "Île-de-France", "Belgium") and its regions, within a radius that depends
// on the work mode (on-site 40 km, hybrid or unspecified 50 km) unless the
// campaign sets one. Remote roles search the countries the brief names.
// Nothing is guessed: a profile that shows no location stays "unknown".

import type { JobAnalysis } from "@/lib/types";
import {
  countryName,
  distanceKm,
  macroAreaCountries,
  nearestCityKm,
  resolvePlace,
  type ResolvedPlace,
} from "./places";

/** `searchRadiusKm` value meaning "the whole country of the location". */
export const WHOLE_COUNTRY = 0;

export interface GeoTarget {
  /** Places with coordinates and how far around them the search reaches. */
  places: { place: ResolvedPlace; radiusKm: number }[];
  /** Countries searched as a whole (remote roles, a country-only brief). */
  countries: string[];
  /** "within 50 km of Paris", "in France or Belgium". */
  label: string;
}

export type LocationVerdict =
  | { status: "match"; detail: string; distanceKm?: number }
  | { status: "unknown"; detail: string }
  | { status: "mismatch"; reason: string; sameCountry: boolean };

export function defaultRadiusKm(locationType: JobAnalysis["locationType"]): number {
  return locationType === "On-site" ? 40 : 50;
}

type JobGeo = Pick<JobAnalysis, "location" | "locationType" | "regions"> & { searchRadiusKm?: number | null };

/** The search area a brief describes, or null when it names no place ARIA
 *  recognises (then nothing is filtered on location). */
export function geoTargetForJob(jd: JobGeo): GeoTarget | null {
  const places: GeoTarget["places"] = [];
  const countries = new Set<string>();
  const areaNames: string[] = [];
  const radius = typeof jd.searchRadiusKm === "number" && jd.searchRadiusKm >= 0 ? jd.searchRadiusKm : null;
  const remote = jd.locationType === "Remote";
  const addPlace = (place: ResolvedPlace) => {
    if (remote || place.kind === "country" || radius === WHOLE_COUNTRY) countries.add(place.country);
    else places.push({ place, radiusKm: radius ?? (place.kind === "region" ? 0 : defaultRadiusKm(jd.locationType)) });
  };
  const preferred = [...countriesNamedIn([jd.location ?? "", ...(jd.regions ?? [])])];
  const location = (jd.location ?? "").trim();
  const resolved = location ? resolvePlace(location, preferred) : null;
  if (resolved) addPlace(resolved);
  // Regions add to the area: a remote role "Europe", a hybrid role "Paris, Lyon".
  // When the location already gives a city, a region tag like "EMEA" does not
  // widen an on-site search.
  for (const region of jd.regions ?? []) {
    const area = macroAreaCountries(region);
    if (area) {
      if (remote || !resolved) {
        area.forEach((k) => countries.add(k));
        areaNames.push(region.trim());
      }
      continue;
    }
    if (/^\s*global\s*$/i.test(region)) return null;
    const place = resolvePlace(region, preferred);
    if (place && (remote || !resolved || place.kind !== "country")) addPlace(place);
  }
  if (places.length === 0 && countries.size === 0) return null;
  return { places, countries: [...countries], label: targetLabel(places, [...countries], areaNames) };
}

function countriesNamedIn(texts: string[]): Set<string> {
  const found = new Set<string>();
  for (const text of texts) {
    const place = text.trim() ? resolvePlace(text) : null;
    if (place) found.add(place.country);
  }
  return found;
}

function targetLabel(places: GeoTarget["places"], countries: string[], areaNames: string[]): string {
  const parts = places.map(({ place, radiusKm }) => radiusKm > 0 ? `within ${radiusKm} km of ${place.label}` : `in ${place.label}`);
  if (areaNames.length) parts.push(`in ${areaNames.join(" or ")}`);
  else if (countries.length > 6) parts.push(`in ${countries.length} countries`);
  else if (countries.length) parts.push(`in ${countries.map(countryName).join(" or ")}`);
  return parts.join(", or ");
}

/** Countries the target covers, for resolving ambiguous names ("Vienne"). */
export function targetCountries(target: GeoTarget): string[] {
  return [...new Set([...target.countries, ...target.places.map((p) => p.place.country)])];
}

function hasPoint(place: ResolvedPlace): place is ResolvedPlace & { lat: number; lon: number } {
  return typeof place.lat === "number" && typeof place.lon === "number";
}

/**
 * Is a profile in the search area?
 * - `location`: the place the profile states (search result text).
 * - `countryHint`: the country of its LinkedIn address (fr.linkedin.com).
 * A stated place outside the area is a mismatch; a country page in another
 * country is a mismatch unless that country borders the area; a profile
 * showing neither stays unknown.
 */
export function locationVerdict(
  profile: { location?: string; countryHint?: string | null },
  target: GeoTarget,
): LocationVerdict {
  const prefer = targetCountries(target);
  const stated = (profile.location ?? "").trim();
  const place = stated ? resolvePlace(stated, prefer) : null;

  // A region alone ("Auvergne-Rhône-Alpes" after a town the gazetteer does
  // not know) that contains the search area says neither in nor out.
  // (A region about the size of the area, Île-de-France for Paris, is in it.)
  if (place && hasPoint(place) && place.kind === "region" && target.places.some(({ place: centre, radiusKm }) =>
    hasPoint(centre) && distanceKm(place, centre) <= place.radiusKm && place.radiusKm > radiusKm + 30)) {
    return { status: "unknown", detail: `${place.label}, town not recognised` };
  }

  if (place && hasPoint(place)) {
    let nearest: { km: number; label: string; radius: number } | null = null;
    for (const { place: centre, radiusKm } of target.places) {
      if (!hasPoint(centre)) continue;
      const km = Math.round(distanceKm(place, centre));
      if (km <= radiusKm + centre.radiusKm + place.radiusKm) {
        return { status: "match", detail: km <= 5 ? `In ${centre.label}` : `${km} km from ${centre.label}`, distanceKm: km };
      }
      if (!nearest || km < nearest.km) nearest = { km, label: centre.label, radius: radiusKm };
    }
    if (target.countries.includes(place.country)) return { status: "match", detail: `In ${countryName(place.country)}` };
    const sameCountry = target.places.some((p) => p.place.country === place.country);
    return {
      status: "mismatch",
      sameCountry,
      reason: nearest && sameCountry
        ? `Based in ${place.label}, ${nearest.km} km from ${nearest.label} (search area: ${nearest.radius} km)`
        : `Based in ${place.label} (${countryName(place.country)}), outside the search area (${target.label})`,
    };
  }

  const country = place?.country ?? profile.countryHint ?? null;
  const fromHint = !place && Boolean(profile.countryHint);
  if (country) {
    if (target.countries.includes(country)) {
      return { status: "match", detail: fromHint ? `LinkedIn page for ${countryName(country)}` : `In ${countryName(country)}` };
    }
    if (target.places.some((p) => p.place.country === country)) {
      return { status: "unknown", detail: `${countryName(country)}, city not shown` };
    }
    // A neighbouring country can be within commuting distance (Geneva for an
    // Annecy role, Belgium for Lille).
    const borders = target.places.some(({ place: centre, radiusKm }) =>
      hasPoint(centre) && nearestCityKm(country, centre) <= Math.max(radiusKm, 50) + centre.radiusKm + 60);
    if (borders) return { status: "unknown", detail: `${countryName(country)}, near the search area` };
    return {
      status: "mismatch",
      sameCountry: false,
      reason: fromHint
        ? `LinkedIn page for ${countryName(country)}, outside the search area (${target.label})`
        : `Based in ${countryName(country)}, outside the search area (${target.label})`,
    };
  }
  return { status: "unknown", detail: stated ? `Location "${stated.slice(0, 60)}" not recognised` : "Location not shown" };
}
