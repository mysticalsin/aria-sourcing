import { test } from "node:test";
import assert from "node:assert/strict";
import { countryFromLinkedInUrl, distanceKm, macroAreaCountries, resolvePlace } from "../src/lib/geo/places";
import { geoTargetForJob, locationVerdict, WHOLE_COUNTRY } from "../src/lib/geo/target";
import { detectEmploymentType, detectWorkMode, employmentTypeStatedIn, workModeStatedIn } from "../src/lib/needs/work-mode";
import { parseEmailAndJD } from "../src/lib/mock-ai";

test("LinkedIn location strings resolve to a city, a region or a country", () => {
  assert.equal(resolvePlace("Greater Paris Metropolitan Region")?.label, "Paris");
  assert.equal(resolvePlace("Région de Paris, France")?.label, "Paris");
  assert.equal(resolvePlace("Lyon et périphérie")?.label, "Lyon");
  assert.equal(resolvePlace("Boulogne-Billancourt, Île-de-France, France")?.label, "Boulogne-Billancourt");
  assert.equal(resolvePlace("Montréal, Québec, Canada")?.country, "CA");
  const idf = resolvePlace("Île-de-France, France");
  assert.equal(idf?.kind, "region");
  assert.equal(resolvePlace("Belgique")?.kind, "country");
  assert.equal(resolvePlace("Belgique")?.country, "BE");
  assert.equal(resolvePlace("Mons-en-Barœul, Hauts-de-France")?.country, "FR");
  assert.equal(resolvePlace("Remote"), null);
  assert.equal(resolvePlace(""), null);
});

test("a name shared by two countries follows the stated country, then the campaign's", () => {
  assert.equal(resolvePlace("Vienne, Auvergne-Rhône-Alpes, France")?.country, "FR");
  assert.equal(resolvePlace("Vienne, Autriche")?.country, "AT");
  assert.equal(resolvePlace("Laval", ["CA"])?.country, "CA");
  assert.equal(resolvePlace("Laval", ["FR"])?.country, "FR");
  // A city named in another country than the one stated is not trusted.
  const london = resolvePlace("London, Ontario, Canada");
  assert.equal(london?.kind, "country");
  assert.equal(london?.country, "CA");
});

test("distances are great-circle kilometres", () => {
  const paris = resolvePlace("Paris")!;
  const lyon = resolvePlace("Lyon")!;
  const km = distanceKm(paris as { lat: number; lon: number }, lyon as { lat: number; lon: number });
  assert.ok(km > 380 && km < 400, `Paris-Lyon ${km}`);
});

test("LinkedIn country subdomains name the member's country", () => {
  assert.equal(countryFromLinkedInUrl("https://fr.linkedin.com/in/jane-doe"), "FR");
  assert.equal(countryFromLinkedInUrl("https://uk.linkedin.com/in/jane-doe"), "GB");
  assert.equal(countryFromLinkedInUrl("https://www.linkedin.com/in/jane-doe"), null);
  assert.equal(countryFromLinkedInUrl("not a url"), null);
});

test("macro areas list their countries", () => {
  assert.ok(macroAreaCountries("Europe")?.includes("FR"));
  assert.ok(!macroAreaCountries("Europe")?.includes("US"));
  assert.deepEqual(macroAreaCountries("Benelux")?.sort(), ["BE", "LU", "NL"]);
  assert.equal(macroAreaCountries("Paris"), null);
});

const jd = (over: Partial<Parameters<typeof geoTargetForJob>[0]>) =>
  ({ location: "Paris", locationType: "Hybrid" as const, regions: [], ...over });

test("an on-site or hybrid role searches around its city", () => {
  const target = geoTargetForJob(jd({}))!;
  assert.equal(target.places[0]!.radiusKm, 50);
  assert.equal(target.label, "within 50 km of Paris");
  assert.equal(geoTargetForJob(jd({ locationType: "On-site" }))!.places[0]!.radiusKm, 40);
  assert.equal(geoTargetForJob(jd({ searchRadiusKm: 100 }))!.places[0]!.radiusKm, 100);
  const whole = geoTargetForJob(jd({ searchRadiusKm: WHOLE_COUNTRY }))!;
  assert.deepEqual(whole.countries, ["FR"]);
  assert.equal(whole.places.length, 0);
});

test("a remote role searches the countries the brief names", () => {
  assert.deepEqual(geoTargetForJob(jd({ locationType: "Remote" }))!.countries, ["FR"]);
  const europe = geoTargetForJob(jd({ locationType: "Remote", location: "", regions: ["Europe"] }))!;
  assert.ok(europe.countries.includes("DE"));
  assert.equal(geoTargetForJob(jd({ locationType: "Remote", location: "", regions: [] })), null);
  assert.equal(geoTargetForJob(jd({ location: "", regions: ["Global"] })), null);
  // A region tag does not widen a city search.
  assert.equal(geoTargetForJob(jd({ regions: ["EMEA"] }))!.countries.length, 0);
});

test("a brief with an unknown place filters nothing", () => {
  assert.equal(geoTargetForJob(jd({ location: "Atlantis" })), null);
});

test("profiles are in, out of, or not placed in the search area", () => {
  const target = geoTargetForJob(jd({}))!;
  assert.equal(locationVerdict({ location: "Boulogne-Billancourt, Île-de-France, France" }, target).status, "match");
  assert.equal(locationVerdict({ location: "Greater Paris Metropolitan Region" }, target).status, "match");
  assert.equal(locationVerdict({ location: "Île-de-France, France" }, target).status, "match");
  const lyon = locationVerdict({ location: "Lyon et périphérie" }, target);
  assert.equal(lyon.status, "mismatch");
  assert.match(lyon.status === "mismatch" ? lyon.reason : "", /Lyon, 39\d km from Paris/);
  assert.equal(lyon.status === "mismatch" && lyon.sameCountry, true);
  const berlin = locationVerdict({ location: "Berlin, Germany" }, target);
  assert.equal(berlin.status, "mismatch");
  assert.equal(locationVerdict({ location: "France" }, target).status, "unknown");
  assert.equal(locationVerdict({}, target).status, "unknown");
  assert.equal(locationVerdict({ location: "Somewhere nice" }, target).status, "unknown");
});

test("a LinkedIn country page outside the area is skipped, a neighbouring one is not", () => {
  const paris = geoTargetForJob(jd({}))!;
  assert.equal(locationVerdict({ countryHint: "DE" }, paris).status, "mismatch");
  assert.equal(locationVerdict({ countryHint: "FR" }, paris).status, "unknown");
  const annecy = geoTargetForJob(jd({ location: "Annecy" }))!;
  assert.equal(locationVerdict({ countryHint: "CH" }, annecy).status, "unknown");
  const lille = geoTargetForJob(jd({ location: "Lille" }))!;
  assert.equal(locationVerdict({ countryHint: "BE" }, lille).status, "unknown");
  // A stated place wins over the country page.
  assert.equal(locationVerdict({ location: "Paris", countryHint: "DE" }, paris).status, "match");
  const remoteFr = geoTargetForJob(jd({ locationType: "Remote" }))!;
  assert.equal(locationVerdict({ countryHint: "FR" }, remoteFr).status, "match");
  assert.equal(locationVerdict({ location: "Marseille" }, remoteFr).status, "match");
  assert.equal(locationVerdict({ location: "Madrid" }, remoteFr).status, "mismatch");
});

test("work mode is read in English and French", () => {
  assert.equal(detectWorkMode("Poste en CDI, 2 jours de télétravail par semaine"), "Hybrid");
  assert.equal(detectWorkMode("Télétravail complet possible"), "Remote");
  assert.equal(detectWorkMode("Mode : hybride"), "Hybrid");
  assert.equal(detectWorkMode("Poste en présentiel à Lyon"), "On-site");
  assert.equal(detectWorkMode("Fully remote, EU time zones"), "Remote");
  assert.equal(detectWorkMode("Hybrid, 2 days remote"), "Hybrid");
  assert.equal(detectWorkMode("Senior engineer"), "Unspecified");
  assert.equal(workModeStatedIn("Hybrid", "hybride"), true);
  assert.equal(workModeStatedIn("Remote", "on site in Paris"), false);
});

test("the heuristic reads a French brief's place", () => {
  const parsed = parseEmailAndJD({ email: "Bonjour,\nNous recherchons un Data Engineer.\nLocalisation : Lyon\nCompétences : Python, Spark" });
  assert.equal(parsed.jobAnalysis.location, "Lyon");
  const based = parseEmailAndJD({ email: "Poste de Développeur Java basé à Toulouse, hybride." });
  assert.equal(based.jobAnalysis.location, "Toulouse");
  assert.equal(based.jobAnalysis.locationType, "Hybrid");
  const mention = parseEmailAndJD({ email: "Mission à Nantes pour un consultant SAP." });
  assert.equal(mention.jobAnalysis.location, "Nantes");
  // "in Python" is not a place.
  const none = parseEmailAndJD({ email: "Strong skills in Python required." });
  assert.equal(none.jobAnalysis.location ?? "", "");
});

test("employment type is read in English and French", () => {
  assert.equal(detectEmploymentType("Contrat : CDI, temps plein"), "Full-time");
  assert.equal(detectEmploymentType("Mission freelance, TJM 550 €"), "Contract");
  assert.equal(detectEmploymentType("CDD de 6 mois"), "Contract");
  assert.equal(detectEmploymentType("Poste à temps partiel"), "Part-time");
  assert.equal(detectEmploymentType("Permanent, full-time role"), "Full-time");
  assert.equal(detectEmploymentType("Autonome et rigoureux"), "Unspecified");
  assert.equal(employmentTypeStatedIn("Full-time", "Contrat : CDI"), true);
  assert.equal(employmentTypeStatedIn("Contract", "Contrat : CDI"), false);
  const parsed = parseEmailAndJD({ email: "Ingénieur DevOps Senior (H/F)\nContrat : CDI, temps plein\nLocalisation : Lyon" });
  assert.equal(parsed.jobAnalysis.employmentType, "Full-time");
});

test("a vast region alone is not a place in the area; a region the size of the area is", () => {
  const lyon = geoTargetForJob({ location: "Lyon", locationType: "Hybrid", regions: [] })!;
  assert.equal(locationVerdict({ location: "La Roche-sur-Foron, Auvergne-Rhône-Alpes" }, lyon).status, "unknown");
  assert.equal(locationVerdict({ location: "Brest, Bretagne, France" }, lyon).status, "mismatch");
  const paris = geoTargetForJob({ location: "Paris", locationType: "Hybrid", regions: [] })!;
  assert.equal(locationVerdict({ location: "Île-de-France, France" }, paris).status, "match");
});
