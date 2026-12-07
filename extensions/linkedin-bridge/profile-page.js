// "Add to ARIA": reads the LinkedIn profile the user has open in this
// browser. No request to LinkedIn: only the page already on screen is read,
// after scrolling it once so its lazy sections (Experience, Education...)
// are drawn. ARIA reads the lines (src/lib/sourcing/profile-page.ts).

/** https://www.linkedin.com/in/<id>, or null for any other page. */
export function profilePageUrl(raw) {
  let url;
  try {
    url = new URL(raw);
  } catch {
    return null;
  }
  if (url.protocol !== "https:" || !/^(?:www\.|[a-z]{2}\.)?linkedin\.com$/i.test(url.hostname)) return null;
  const match = /^\/in\/([A-Za-z0-9%_-]{3,100})\/?/.exec(url.pathname);
  return match ? `https://www.linkedin.com/in/${match[1]}` : null;
}

/** A page a read after a scan may open: a profile, or its "Show all
 *  experiences" page, exactly as ARIA builds them (profile-reads.ts). */
export function isReadablePage(url) {
  return typeof url === "string" && /^https:\/\/www\.linkedin\.com\/in\/[A-Za-z0-9%_-]{3,100}\/(?:details\/experience\/)?$/.test(url);
}

/** The lines to send: trimmed, no empty line, no line repeated right after
 *  itself (LinkedIn prints text twice for screen readers), bounded. */
export function cleanLines(lines, max = 1500) {
  const out = [];
  for (const raw of lines) {
    if (typeof raw !== "string") continue;
    const line = raw.replace(/\s+/g, " ").trim().slice(0, 2000);
    if (!line || out[out.length - 1] === line) continue;
    out.push(line);
    if (out.length >= max) break;
  }
  return out;
}

/** Runs in the LinkedIn tab: is the profile drawn yet (its name and the
 *  cards below it)? Self-contained, like the functions below. */
export function profileDrawn() {
  const main = document.querySelector("main");
  return Boolean(main && main.querySelector("h1") && main.querySelectorAll("section").length >= 3);
}

/** Runs in the LinkedIn tab: one step down the page, so lazy cards draw.
 *  Driven from the service worker: timers in a hidden tab wait a second. */
export function scrollStep(last) {
  if (last) window.scrollTo(0, 0);
  else window.scrollBy(0, Math.round(window.innerHeight * 1.5));
}

/**
 * Runs inside the LinkedIn tab (chrome.scripting.executeScript, isolated
 * world). Self-contained: it cannot use this module's other functions.
 * `scroll`: scroll the page first so its lazy cards draw (the popup's Add);
 * a read after a scan scrolls from the service worker instead.
 */
export async function readOpenProfilePage(scroll = true) {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const main = document.querySelector("main") || document.body;
  if (scroll) {
    const start = window.scrollY;
    for (let i = 0; i < 10; i += 1) {
      window.scrollBy(0, Math.round(window.innerHeight * 0.9));
      await pause(300);
    }
    window.scrollTo(0, start);
  }
  const textOf = (el) => el.innerText || el.textContent || "";
  // The top card (name, headline, place) as drawn.
  const heading = main.querySelector("h1");
  const top = (heading && heading.closest("section")) || main.querySelector("section");
  // Each profile card holds an anchor (<div id="experience">) that names it
  // whatever the page's language: ARIA reads the sections by these names,
  // not by their headings (a real page did not match the headings, v0.4.0).
  const NAMES = {
    about: "About", experience: "Experience", education: "Education", skills: "Skills", languages: "Languages",
    licenses_and_certifications: "Licenses & certifications", certifications: "Licenses & certifications",
    volunteering_experience: "Volunteering", volunteer_experience: "Volunteering", projects: "Projects",
    honors_and_awards: "Honors & awards", courses: "Courses", publications: "Publications",
    recommendations: "Recommendations", interests: "Interests", content_collections: "Activity",
    activity: "Activity", featured: "Featured", services: "Services", causes: "Causes",
  };
  const anchors = Object.keys(NAMES).map((id) => `#${id}`).join(",");
  // A card's visible text: LinkedIn's aria-hidden spans (the screen-reader
  // copy sits next to each), else the card as drawn.
  const cardLines = (el) => {
    const spans = Array.from(el.querySelectorAll('span[aria-hidden="true"]')).map(textOf);
    return spans.length >= 2 ? spans : textOf(el).split("\n");
  };
  const structured = top ? textOf(top).split("\n") : [];
  let named = 0;
  for (const section of Array.from(main.querySelectorAll("section"))) {
    if (section === top || (top && top.contains(section)) || (section.parentElement && section.parentElement.closest("section"))) continue;
    const anchor = section.querySelector(anchors);
    if (anchor) named += 1;
    structured.push(anchor ? NAMES[anchor.id] : "Other section", ...cardLines(section));
  }
  const lines = named > 0 ? structured : textOf(main).split("\n");
  // The profile photo of the top card (not the banner behind it): LinkedIn
  // serves it from media.licdn.com under ".../profile-displayphoto...".
  const name = heading ? (heading.innerText || heading.textContent || "").trim() : "";
  const photo = Array.from((top || main).querySelectorAll("img"))
    .map((img) => ({ src: img.currentSrc || img.src || "", alt: img.alt || "" }))
    .find((img) => /^https:\/\/media\.licdn\.com\//.test(img.src) && !/displaybackgroundimage|company-logo|school-logo/i.test(img.src)
      && (/profile-displayphoto/i.test(img.src) || (name && img.alt.includes(name))));
  return {
    url: location.href,
    // "Show all experiences" opens /in/<id>/details/experience/: every job.
    section: /\/details\/experience\/?/.test(location.pathname) ? "experience" : undefined,
    title: document.title,
    name,
    ...(photo ? { photo: photo.src.slice(0, 2000) } : {}),
    lines: lines.map((line) => String(line).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 3000),
  };
}
