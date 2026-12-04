// Recognises a place in a location string ("Lyon et périphérie", "Greater
// Paris Metropolitan Region", "Montréal, Québec, Canada") with the offline
// gazetteer, and measures distances. Only location strings go in here, never
// a whole profile text: "Nice" or "Tours" are places in a location line, not
// in a sentence.

import { COUNTRIES, MACRO_AREAS, PLACES, type CountryEntry, type PlaceEntry } from "./gazetteer";

export interface ResolvedPlace {
  /** What the place is called in the UI ("Lyon", "Île-de-France", "France"). */
  label: string;
  /** ISO 3166-1 alpha-2. */
  country: string;
  kind: "city" | "region" | "country";
  /** City and region centres; a country has none. */
  lat?: number;
  lon?: number;
  /** How far a region reaches from its centre; 0 for a city. */
  radiusKm: number;
}

/** Lower case, no accents, ligatures spelled out, punctuation as spaces. */
export function foldPlaceText(text: string): string {
  return text
    .replace(/[œŒ]/g, "oe").replace(/[æÆ]/g, "ae").replace(/ß/g, "ss")
    .replace(/[łŁ]/g, "l").replace(/[øØ]/g, "o").replace(/[đĐ]/g, "d")
    .normalize("NFD").replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

type Entry =
  | { kind: "country"; country: CountryEntry }
  | { kind: "place"; place: PlaceEntry };

const COUNTRY_BY_ISO = new Map(COUNTRIES.map((k) => [k.iso, k]));

/** Folded name -> everything it can name, longest names first. */
const INDEX: { key: string; entries: Entry[] }[] = (() => {
  const byKey = new Map<string, Entry[]>();
  const add = (name: string, entry: Entry) => {
    const key = foldPlaceText(name);
    if (!key) return;
    const list = byKey.get(key) ?? [];
    list.push(entry);
    byKey.set(key, list);
  };
  for (const country of COUNTRIES) for (const name of country.names) add(name, { kind: "country", country });
  for (const place of PLACES) for (const name of [place.name, ...(place.aliases ?? [])]) add(name, { kind: "place", place });
  return [...byKey.entries()]
    .map(([key, entries]) => ({ key, entries }))
    .sort((a, b) => b.key.length - a.key.length);
})();

interface Hit { key: string; start: number; end: number; entries: Entry[] }

/** Place names that are also everyday words ("somewhere nice", "guided
 *  tours", "reading"): they count only when written with a capital. */
const COMMON_WORDS = new Set(["nice", "tours", "reading", "cork", "vienne", "essen", "zug", "mons", "bron", "pau", "sion", "nancy", "faro", "cannes", "laval", "valence", "lima"]);

function capitalisedIn(original: string, key: string): boolean {
  const word = key[0]!.toUpperCase() + key.slice(1);
  return new RegExp(`(?:^|[^\\p{L}])${word}(?![\\p{L}])`, "u").test(original);
}

/** Whole-word occurrences, longest names first, never overlapping. */
function scan(folded: string): Hit[] {
  const padded = ` ${folded} `;
  const taken: [number, number][] = [];
  const hits: Hit[] = [];
  for (const { key, entries } of INDEX) {
    let from = 0;
    for (;;) {
      const at = padded.indexOf(` ${key} `, from);
      if (at < 0) break;
      const start = at + 1;
      const end = start + key.length;
      from = start;
      if (taken.some(([s, e]) => start < e && end > s)) continue;
      taken.push([start, end]);
      hits.push({ key, start, end, entries });
    }
  }
  return hits.sort((a, b) => a.start - b.start);
}

function fromPlace(place: PlaceEntry): ResolvedPlace {
  const radiusKm = place.radiusKm ?? 0;
  return { label: place.name, country: place.country, kind: radiusKm > 0 ? "region" : "city", lat: place.lat, lon: place.lon, radiusKm };
}

function fromCountry(country: CountryEntry): ResolvedPlace {
  return { label: country.names[0]!, country: country.iso, kind: "country", radiusKm: 0 };
}

/**
 * The place a location string names, or null. A city wins over the region
 * and country around it; a name shared by places in several countries goes
 * to the country the text states, then to `preferCountries` (the campaign's),
 * then to the first listed. A city in another country than the one the text
 * states ("London, Ontario, Canada") is not trusted: the country is returned.
 */
export function resolvePlace(text: string, preferCountries: readonly string[] = []): ResolvedPlace | null {
  const folded = foldPlaceText(text ?? "");
  if (!folded) return null;
  const hits = scan(folded).filter((hit) => !COMMON_WORDS.has(hit.key) || capitalisedIn(text, hit.key));
  if (hits.length === 0) return null;
  const stated = new Set<string>();
  for (const hit of hits) {
    for (const entry of hit.entries) {
      if (entry.kind === "country") stated.add(entry.country.iso);
      // A region names its country too ("Ontario" is in Canada).
      else if ((entry.place.radiusKm ?? 0) > 0 && hit.entries.length === 1) stated.add(entry.place.country);
    }
  }
  const pick = (places: PlaceEntry[]): PlaceEntry | undefined =>
    places.find((p) => stated.has(p.country)) ??
    (stated.size === 0 ? places.find((p) => preferCountries.includes(p.country)) ?? places[0] : undefined);

  for (const wantRegion of [false, true]) {
    for (const hit of hits) {
      const places = hit.entries
        .filter((e): e is Extract<Entry, { kind: "place" }> => e.kind === "place")
        .map((e) => e.place)
        .filter((p) => ((p.radiusKm ?? 0) > 0) === wantRegion);
      const chosen = places.length ? pick(places) : undefined;
      if (chosen) return fromPlace(chosen);
    }
  }
  const first = hits.flatMap((h) => h.entries).find((e) => e.kind === "country");
  return first?.kind === "country" ? fromCountry(first.country) : null;
}

/** Words a location line carries around place names. */
const PLACE_FILLER = new Set([
  "greater", "area", "region", "metropolitan", "metro", "city", "county", "province", "state", "district",
  "et", "peripherie", "environs", "alentours", "agglomeration", "ville", "grand", "de", "du", "des", "la", "le", "les",
  "l", "d", "of", "the", "and", "en", "zone", "capitale", "capital",
]);

/** True when a short text names only places ("Lyon et périphérie",
 *  "Paris, Île-de-France, France"), not "Acme Paris" or a job title. */
export function isPlaceOnly(text: string): boolean {
  const folded = foldPlaceText(text ?? "");
  if (!folded || folded.split(" ").length > 8) return false;
  const hits = scan(folded).filter((hit) => !COMMON_WORDS.has(hit.key) || capitalisedIn(text, hit.key));
  if (hits.length === 0) return false;
  // Hit offsets are positions in the space-padded text scan() searched.
  let rest = ` ${folded} `;
  for (const hit of hits) {
    rest = rest.slice(0, hit.start) + " ".repeat(hit.end - hit.start) + rest.slice(hit.end);
  }
  return rest.split(" ").filter(Boolean).every((word) => PLACE_FILLER.has(word));
}

/** Countries a macro area ("Europe", "EMEA", "Benelux") covers, or null. */
export function macroAreaCountries(text: string): string[] | null {
  const folded = foldPlaceText(text ?? "");
  if (!folded) return null;
  for (const area of MACRO_AREAS) {
    if (area.names.some((name) => foldPlaceText(name) === folded)) {
      return COUNTRIES.filter(area.countries).map((k) => k.iso);
    }
  }
  return null;
}

export function countryName(iso: string): string {
  return COUNTRY_BY_ISO.get(iso)?.names[0] ?? iso;
}

const COUNTRY_BY_LINKEDIN = new Map(COUNTRIES.filter((k) => k.linkedin).map((k) => [k.linkedin!, k.iso]));

/** The member's country LinkedIn shows in a public profile address
 *  (fr.linkedin.com/in/... -> "FR"); null for www and unknown hosts. */
export function countryFromLinkedInUrl(raw: string): string | null {
  let host: string;
  try { host = new URL(raw).hostname.toLowerCase(); } catch { return null; }
  const match = /^([a-z]{2})\.linkedin\.com$/.exec(host);
  return match ? COUNTRY_BY_LINKEDIN.get(match[1]!) ?? null : null;
}

/** Great-circle distance in km. */
export function distanceKm(a: { lat: number; lon: number }, b: { lat: number; lon: number }): number {
  const rad = Math.PI / 180;
  const dLat = (b.lat - a.lat) * rad;
  const dLon = (b.lon - a.lon) * rad;
  const h = Math.sin(dLat / 2) ** 2 + Math.cos(a.lat * rad) * Math.cos(b.lat * rad) * Math.sin(dLon / 2) ** 2;
  return 2 * 6371 * Math.asin(Math.min(1, Math.sqrt(h)));
}

/** How close the nearest listed city of `country` is to a point (border
 *  areas: Geneva for Annecy, Monaco for Nice, Belgium for Lille). */
export function nearestCityKm(country: string, point: { lat: number; lon: number }): number {
  let best = Infinity;
  for (const place of PLACES) {
    if (place.country !== country || (place.radiusKm ?? 0) > 0) continue;
    best = Math.min(best, distanceKm(point, place));
  }
  return best;
}

/** Search phrases for a place: its name plus the labels LinkedIn members of
 *  that area show ("Paris" -> "Île-de-France"). */
export function placeSearchLabels(place: ResolvedPlace): string[] {
  const entry = PLACES.find((p) => p.name === place.label && p.country === place.country);
  const labels = entry?.searchLabels?.length ? entry.searchLabels : [place.label];
  return [...new Set(labels)];
}

/** Listed towns within `radiusKm` of a point, nearest first (a search sweep
 *  over the places people write on their profile: Villeurbanne, Écully...). */
export function townsAround(centre: { lat: number; lon: number; country: string; label: string }, radiusKm: number, max = 4): string[] {
  return PLACES
    .filter((p) => (p.radiusKm ?? 0) === 0 && p.country === centre.country && p.name !== centre.label)
    .map((p) => ({ name: p.name, km: distanceKm(centre, p) }))
    .filter((t) => t.km > 2 && t.km <= radiusKm)
    .sort((a, b) => a.km - b.km)
    .slice(0, max)
    .map((t) => t.name);
}
