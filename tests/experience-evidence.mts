import { test } from "node:test";
import assert from "node:assert/strict";
import { experienceLine, monthsCovered, readExperience, readYearsClaims } from "../src/lib/sourcing/experience-evidence";

const NOW = new Date("2026-12-07T00:00:00Z");

test("jobs are read from the public page text Claude cites (real result shapes)", () => {
  // Three texts saved by the live runs of shift 476.
  const [sopra] = readExperience("… Experience: Sopra Steria Graphic Ingénieur DevOps Sopra Steria Feb 2020 - Present 4 years 11 months Lyon Ingénieur DevOps · Formation initiale ...", NOW);
  assert.deepEqual({ ...sopra }, {
    title: "Ingénieur DevOps", company: "Sopra Steria", from: "Feb 2020", to: "Present", current: true, months: 59,
    // "Present" ends where the page's length does: the search engine read it
    // in early 2025, not today.
    startIndex: 2020 * 12 + 1, endIndex: 2024 * 12 + 11, place: "Lyon",
  });
  const [devoteam] = readExperience("Experience: Devoteam Graphic Ingénieur DevOps Devoteam Sep 2023 - Present 1 year 4 months Lyon, Auvergne-Rhône-Alpes, France Ingénieur DevOps · E...", NOW);
  assert.equal(devoteam!.title, "Ingénieur DevOps");
  assert.equal(devoteam!.company, "Devoteam");
  assert.equal(devoteam!.place, "Lyon, Auvergne-Rhône-Alpes, France");
  assert.equal(devoteam!.months, 16);
  const [expertime] = readExperience("Experience: EXPERTIME Graphic Cloud Administrator EXPERTIME Nov 2022 - Present 1 year 7 months Lyon, Auvergne-Rhône-Alpes, France Experience -...", NOW);
  assert.equal(expertime!.title, "Cloud Administrator");
  assert.equal(expertime!.company, "EXPERTIME");
  assert.equal(experienceLine(expertime!), "Cloud Administrator · EXPERTIME · Nov 2022 – Present (1 yr 7 mos) · Lyon, Auvergne-Rhône-Alpes, France");
});

test("past jobs, several jobs at one employer and the French page", () => {
  const text = "Experience Mantu Graphic Mantu 8 years 3 months Ingénieur DevOps Senior Jan 2020 - Present 4 years 11 months Lyon Ingénieur DevOps Sep 2016 - Dec 2019 3 years 4 months Capgemini Graphic Administrateur systèmes Capgemini Sep 2012 - Aug 2016 4 years Villeurbanne Education EPITECH Graphic Master 2007 - 2012";
  const jobs = readExperience(text, NOW);
  assert.deepEqual(jobs.map((j) => [j.title, j.company ?? "", j.current, j.place ?? ""]), [
    ["Ingénieur DevOps Senior", "Mantu", true, "Lyon"],
    ["Ingénieur DevOps", "", false, ""],
    ["Administrateur systèmes", "Capgemini", false, "Villeurbanne"],
  ]);
  assert.equal(jobs[1]!.months, 40);
  const fr = readExperience("Expérience Ingénieur DevOps Mantu janv. 2016 - aujourd’hui · 10 ans 11 mois Lyon et périphérie · Technicien support Orange juil. 2013 - déc. 2015 · 2 ans 6 mois", NOW);
  assert.deepEqual(fr.map((j) => [j.title, j.from, j.to, j.months, j.place ?? ""]), [
    ["Ingénieur DevOps Mantu", "janv. 2016", "Present", 131, "Lyon et périphérie"],
    ["Technicien support Orange", "juil. 2013", "déc. 2015", 30, ""],
  ]);
  // The length and the place after a separator (the signed-in page's way).
  const [joined] = readExperience("Ingénieur DevOps Mantu Jan 2020 - Present · 4 yrs 11 mos · Lyon, Auvergne-Rhône-Alpes, France · Hybrid", NOW);
  assert.equal(joined?.place, "Lyon, Auvergne-Rhône-Alpes, France");
  assert.equal(joined?.months, 59);
  // Without a shown length the dates give it.
  const [dated] = readExperience("Data Engineer Acme Mar 2019 - Jun 2021", NOW);
  assert.equal(dated!.months, 28);
});

test("degrees, the education section and nonsense dates are not jobs", () => {
  assert.deepEqual(readExperience("Mastère DevOps Ynov 2022 - 2024", NOW), []);
  assert.deepEqual(readExperience("Master Informatique Université Lyon 1 2015 - 2017", NOW), []);
  // A Scrum Master is a job. Text saved by the live run of shift 477.
  const [scrum] = readExperience("Experience ITS Services Graphic Ingénieur DevOps et Scrum Master ITS Services Jul 2023 - Present 1 year 6 months Université Lumière Lyon 2 Uni...", NOW);
  assert.deepEqual([scrum?.title, scrum?.company, scrum?.months, scrum?.place], ["Ingénieur DevOps et Scrum Master", "ITS Services", 18, undefined]);
  assert.deepEqual(readExperience("Formation EPITECH Ingénieur informatique 2008 - 2013", NOW), []);
  assert.deepEqual(readExperience("DevOps Acme 2030 - Present", NOW), []);
  assert.deepEqual(readExperience("DevOps Acme 2020 - 2015", NOW), []);
  assert.deepEqual(readExperience("Kubernetes, Terraform, Docker", NOW), []);
  // "en cours" is "Present", not the "Cours" heading.
  assert.equal(readExperience("Expérience Ingénieur DevOps Alten mars 2021 - en cours", NOW)[0]?.current, true);
});

test("months in several jobs count an overlap once", () => {
  const jobs = readExperience("DevOps A Jan 2018 - Dec 2019 · DevOps B Jun 2019 - Jun 2020 · DevOps C Jan 2022 - Dec 2022", NOW);
  assert.equal(jobs.length, 3);
  assert.equal(monthsCovered(jobs), 30 + 12);
});

test("what people write about their own experience", () => {
  assert.deepEqual(readYearsClaims("Après plus de 10 ans en tant qu'ingénieur DevOps en France, je réfléchis à une expatriation.").map((c) => [c.years, c.experience, c.about]),
    [[10, false, "en tant qu'ingénieur DevOps en France, je réfléchis à une expatriation"]]);
  assert.deepEqual(readYearsClaims("Ingénieur DevOps / SRE avec plus de 20 ans d'expérience").map((c) => [c.years, c.experience]), [[20, true]]);
  assert.deepEqual(readYearsClaims("DevOps Engineer with 8+ years of experience in cloud").map((c) => [c.years, c.experience]), [[8, true]]);
  assert.deepEqual(readYearsClaims("Il y a 10 ans j'ai commencé. 3 years ago I moved."), []);
  // A job ad the person shared is not their experience.
  assert.deepEqual(readYearsClaims("Nous recrutons un Ingénieur DevOps avec 5 ans d'expérience à Lyon !"), []);
  assert.deepEqual(readYearsClaims("We are looking for a DevOps Engineer with 3+ years of experience"), []);
  // The words stop at the next number: "dont 5" is not "10 ans ... DevOps".
  assert.deepEqual(readYearsClaims("10 ans dans l'IT dont 5 en DevOps").map((c) => c.about), ["dans l'IT dont"]);
});

test("experience reading stays linear on hostile text", () => {
  const hostile = [
    "Jan 2020 - ".repeat(300),
    "A Graphic ".repeat(400) + "Jan 2020 - Present",
    ("Ingénieur DevOps " + "4 years ".repeat(50)).repeat(20) + "2020 - 2021",
    "10 ans ".repeat(500),
    "Lyon, ".repeat(300) + "Mar 2019 - Present 2 years " + "Lyon, ".repeat(300),
  ];
  for (const text of hostile) {
    const t0 = Date.now();
    readExperience(text, NOW);
    readYearsClaims(text);
    assert.ok(Date.now() - t0 < 300, `slow on: ${text.slice(0, 30)}`);
  }
});
