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

/**
 * Runs inside the LinkedIn tab (chrome.scripting.executeScript, isolated
 * world). Self-contained: it cannot use this module's other functions.
 */
export async function readOpenProfilePage() {
  const pause = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const main = document.querySelector("main") || document.body;
  const start = window.scrollY;
  for (let i = 0; i < 10; i += 1) {
    window.scrollBy(0, Math.round(window.innerHeight * 0.9));
    await pause(300);
  }
  window.scrollTo(0, start);
  // The top card (name, headline, place) as drawn; below it, LinkedIn puts
  // the visible text of each block in aria-hidden spans (the screen-reader
  // copy sits next to it), section headings included. When that markup is
  // not there, the whole page as drawn.
  const top = main.querySelector("section");
  const topLines = top ? (top.innerText || "").split("\n") : [];
  const spans = Array.from(main.querySelectorAll('span[aria-hidden="true"]'))
    .filter((el) => !top || !top.contains(el))
    .map((el) => el.innerText || el.textContent || "");
  const lines = spans.length >= 20 ? [...topLines, ...spans] : (main.innerText || "").split("\n");
  const heading = main.querySelector("h1");
  return {
    url: location.href,
    // "Show all experiences" opens /in/<id>/details/experience/: every job.
    section: /\/details\/experience\/?/.test(location.pathname) ? "experience" : undefined,
    title: document.title,
    name: heading ? (heading.innerText || heading.textContent || "").trim() : "",
    lines: lines.map((line) => String(line).replace(/\s+/g, " ").trim()).filter(Boolean).slice(0, 3000),
  };
}
