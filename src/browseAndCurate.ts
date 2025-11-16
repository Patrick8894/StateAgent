// src/browseAndCurate.ts
import fs from "fs";
import path from "path";
import { chromium, Browser, BrowserContext, Page } from "playwright";
import {
  DomSnapshot,
  PlanStepContext,
  CandidateAction,
} from "./types";
import { waitForDomStable } from "./util/waitForDomStable";

/**
 * Configuration for a single browse+curate run
 */
export interface BrowseConfig {
  startUrl: string;
  headless?: boolean;
  /**
   * Optional login or setup function (e.g. authenticate user) before snapshot.
   * This lets you plug in app-specific login logic without baking it into this file.
   */
  loginFn?: (page: Page) => Promise<void>;
}

/**
 * Return the path to the shared session file, if it exists.
 * We use a single global session for all apps: auth/session.json
 */
function getSharedStorageStatePath(): string | null {
  const authDir = path.join(process.cwd(), "auth");
  const statePath = path.join(authDir, "session.json");
  if (fs.existsSync(statePath)) {
    return statePath;
  }
  return null;
}

/**
 * Launch a browser and open a page at the given URL.
 * If a shared login session exists in ./auth/session.json, it will be loaded.
 */
export async function createBrowserAndPage(
  config: BrowseConfig
): Promise<{ context: BrowserContext; browser: Browser; page: Page }> {
  const browser = await chromium.launch({
    headless: config.headless ?? true,
  });

  const sharedStatePath = getSharedStorageStatePath();
  let context: BrowserContext;

  if (sharedStatePath) {
    console.log(
      `[createBrowserAndPage] Using shared storage state: ${sharedStatePath}`
    );
    context = await browser.newContext({ storageState: sharedStatePath });
  } else {
    context = await browser.newContext();
  }

  const page = await context.newPage();

  if (config.loginFn) {
    await config.loginFn(page);
  }

  await page.goto(config.startUrl, {
    waitUntil: "domcontentloaded", // or "load"
    timeout: 90_000,
  });

  await waitForDomStable(page, 3000, 15000);

  return { context, browser, page };
}

type BBox = [number, number, number, number]; // [x, y, width, height]

/**
 * Get the bounding box of the "top" dialog/modal, if any.
 *
 * For now we treat the last dialog in DOM order as the top-most overlay.
 * This works well for most modal stacks (each new modal is appended).
 */
function getTopDialogBBox(snapshot: DomSnapshot): BBox | null {
  if (!snapshot.dialogs.length) return null;

  const last = snapshot.dialogs[snapshot.dialogs.length - 1] as any;
  if (!last.bbox) return null;

  return last.bbox as BBox;
}

/**
 * Take a DOM snapshot from the current page (visible area only).
 *
 * This runs mostly in the page context via page.evaluate, so it's independent
 * of any specific app. We just collect semantic info (text, roles, labels, etc.).
 */
export async function getDomSnapshot(page: Page): Promise<DomSnapshot> {

  await waitForDomStable(page, 5000, 30000);

  const url = page.url();
  const viewportSize = page.viewportSize() || { width: 1280, height: 720 };
  const scrollY = await page.evaluate(() => window.scrollY || 0);

  // Collect headings, clickables, inputs, dialogs, and a simple structural fingerprint.
  const {
    headings,
    clickables,
    inputs,
    dialogs,
    fingerprint,
  } = await page.evaluate(() => {
    const normalizeText = (t: string | null | undefined) =>
      (t || "").replace(/\s+/g, " ").trim();

    const isVisible = (el: Element) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (
        style.visibility === "hidden" ||
        style.display === "none" ||
        rect.width === 0 ||
        rect.height === 0
      ) {
        return false;
      }
      return true;
    };

    const headingsArr: string[] = [];
    document
      .querySelectorAll("h1, h2, h3, [role='heading']")
      .forEach((el) => headingsArr.push(normalizeText(el.textContent)));

    const clickablesArr: any[] = [];
    let clickableIndex = 0;
    const clickableSelector =
  'button, [role="button"], a[href], [role="menuitem"], [role="link"], [role="tab"], [role="treeitem"], [tabindex]:not([tabindex="-1"])';


    document.querySelectorAll(clickableSelector).forEach((el) => {
      const htmlEl = el as HTMLElement;
      const rect = htmlEl.getBoundingClientRect();
      const visible = isVisible(htmlEl);
      const text = normalizeText(htmlEl.innerText || htmlEl.textContent || "");
      const ariaLabel = normalizeText(htmlEl.getAttribute("aria-label"));
      const title = normalizeText(htmlEl.getAttribute("title"));
      const href = htmlEl.getAttribute("href");
      const role = htmlEl.getAttribute("role");
      const tag = htmlEl.tagName.toLowerCase();
      const classes = Array.from(htmlEl.classList);

      const isButtonLike =
        tag === "button" ||
        tag === "a" ||
        role === "button" ||
        role === "menuitem" ||
        role === "tab" ||
        role === "treeitem" ||
        role === "link";

      // Filter out invisible or empty things
      if (!visible) return;
      if (!text && !ariaLabel && !title && !href) return;

      // If it's not clearly a button-like thing and the text is huge,
      // it's probably a container with lots of content (e.g., whole modal body).
      if (!isButtonLike && text.length > 120) {
        return;
      }

      clickablesArr.push({
        id: `c${clickableIndex++}`,
        tag,
        role,
        text,
        ariaLabel,
        title,
        href,
        classes,
        bbox: [
          Math.round(rect.x),
          Math.round(rect.y),
          Math.round(rect.width),
          Math.round(rect.height),
        ],
        visible,
      });
    });

    const inputsArr: any[] = [];
    let inputIndex = 0;
    const inputSelector = "input, textarea, select";

    document.querySelectorAll(inputSelector).forEach((el) => {
      const htmlEl = el as HTMLElement & {
        value?: string;
        type?: string;
        name?: string;
      };
      const rect = htmlEl.getBoundingClientRect();
      const visible = isVisible(htmlEl);

      if (!visible) return;

      // Try to find an associated label
      let labelText: string | null = null;
      const id = htmlEl.getAttribute("id");
      if (id) {
        const label = document.querySelector(`label[for="${id}"]`);
        if (label) {
          labelText = normalizeText(label.textContent);
        }
      }
      if (!labelText) {
        // Check parent label
        const labelParent = htmlEl.closest("label");
        if (labelParent) {
          labelText = normalizeText(labelParent.textContent);
        }
      }

      const placeholder = normalizeText(htmlEl.getAttribute("placeholder"));
      const ariaLabel = normalizeText(htmlEl.getAttribute("aria-label"));

      const label =
        labelText || ariaLabel || normalizeText(htmlEl.getAttribute("name"));

      inputsArr.push({
        id: `i${inputIndex++}`,
        tag: htmlEl.tagName.toLowerCase(),
        type: htmlEl.getAttribute("type"),
        label,
        placeholder,
        name: htmlEl.getAttribute("name"),
        value: htmlEl.value ?? null,
        bbox: [
          Math.round(rect.x),
          Math.round(rect.y),
          Math.round(rect.width),
          Math.round(rect.height),
        ],
        visible,
      });
    });

    // Deduplicate clickables by text/label/title/href + bbox
    const dedupedClickables: any[] = [];
    const seen = new Set<string>();

    for (const c of clickablesArr) {
      const key = [
        c.text,
        c.ariaLabel,
        c.title,
        c.href,
        c.bbox.join(","),
      ].join("|");

      if (seen.has(key)) continue;
      seen.add(key);
      dedupedClickables.push(c);
    }

    const dialogsArr: any[] = [];
    let dialogIndex = 0;

    const dialogSelector = "dialog, [role='dialog'], [aria-modal='true']";
    document.querySelectorAll(dialogSelector).forEach((el) => {
      const htmlEl = el as HTMLElement;
      const rect = htmlEl.getBoundingClientRect();
      const visible = isVisible(htmlEl);
      if (!visible) return;

      const titleEl =
        htmlEl.querySelector("h1, h2, h3, [role='heading']") || htmlEl;
      const title = normalizeText(titleEl.textContent);
      const text = normalizeText(htmlEl.innerText || htmlEl.textContent || "");

      dialogsArr.push({
        id: `d${dialogIndex++}`,
        title,
        text,
        bbox: [
          Math.round(rect.x),
          Math.round(rect.y),
          Math.round(rect.width),
          Math.round(rect.height),
        ],
      });
    });

    // Simple structural fingerprint: counts + top headings text
    const fingerprintParts = [
      `h:${headingsArr.length}`,
      `c:${clickablesArr.length}`,
      `i:${inputsArr.length}`,
      `d:${dialogsArr.length}`,
      `headings:${headingsArr.slice(0, 5).join("|").toLowerCase()}`,
    ];
    const fingerprint = fingerprintParts.join(";");

    return {
      headings: headingsArr,
      clickables: dedupedClickables,
      inputs: inputsArr,
      dialogs: dialogsArr,
      fingerprint,
    };
  });

  const snapshot: DomSnapshot = {
    url,
    viewport: {
      width: viewportSize.width,
      height: viewportSize.height,
      scrollY,
    },
    headings,
    clickables,
    inputs,
    dialogs,
    structureFingerprint: fingerprint,
  };

  return snapshot;
}

/**
 * Extract rough keywords from a textual goal/success signals for scoring.
 */
function extractKeywords(goal: string, extraSignals: string[] = []): string[] {
  const text = [goal, ...extraSignals].join(" ").toLowerCase();
  const tokens = text
    .split(/[^a-z0-9]+/i)
    .map((t) => t.trim())
    .filter((t) => t.length > 2);

  const stopwords = new Set([
    "the",
    "and",
    "for",
    "with",
    "into",
    "from",
    "open",
    "page",
    "view",
    "tab",
    "new",
    "create",
    "edit",
    "filter",
    "settings",
    "project",
    "issue",
    "task",
  ]);
  // we keep some domain words (project, filter, etc.), but you can adjust above

  const unique = Array.from(new Set(tokens));
  return unique.filter((t) => !stopwords.has(t));
}

/**
 * Compute a match score between some text and the goal keywords.
 */
function scoreTextAgainstKeywords(
  text: string,
  keywords: string[]
): number {
  const lower = text.toLowerCase();
  let score = 0;

  for (const kw of keywords) {
    if (!kw) continue;
    if (lower === kw) {
      score += 5; // exact match
    } else if (lower.includes(kw)) {
      score += 2; // partial match
    }
  }

  return score;
}

function clip(text: string, max = 100): string {
  if (!text) return "";
  if (text.length <= max) return text;
  return text.slice(0, max) + "...";
}

/**
 * Curate candidate actions for a given GOAL and the current DOM (via Page).
 *
 * This version:
 *  - uses structural signals (dialogs/menus/focus/ARIA) to scope to the "top" layer
 *  - collects clickables inside that scope
 *  - scores them against the goal
 *  - adds a scroll action if no strong clickable matches are found
 *
 * Note: this variant does NOT yet create TYPE actions (no formValues here).
 */
export async function curateCandidateActions(
  goal: string,
  page: Page,
  maxActions = 100
): Promise<CandidateAction[]> {
  const keywords = extractKeywords(goal);
  const actions: CandidateAction[] = [];

  // 1) Gather clickables inside the current interactive scope in the page.
  //    We do this entirely in the page context (no coordinates-based modal containment).
  const rawClickables: {
    id: string;
    text: string;
    ariaLabel: string | null;
    title: string | null;
    href: string | null;
    bbox: BBox;
  }[] = await page.evaluate(() => {
    type BBox = [number, number, number, number];

    const normalizeText = (t: string | null | undefined) =>
      (t || "").replace(/\s+/g, " ").trim();

    const isVisible = (el: Element) => {
      const rect = (el as HTMLElement).getBoundingClientRect();
      const style = window.getComputedStyle(el);
      if (
        style.visibility === "hidden" ||
        style.display === "none" ||
        rect.width === 0 ||
        rect.height === 0
      ) {
        return false;
      }
      return true;
    };

    const overlaySelector =
      'dialog[open], [role="dialog"][aria-modal="true"], [role="menu"], [role="listbox"]';

    const overlays = Array.from(
      document.querySelectorAll<HTMLElement>(overlaySelector)
    );

    const active = document.activeElement as HTMLElement | null;
    let activeOverlay: HTMLElement | null = null;
    if (active) {
      activeOverlay = active.closest(
        'dialog[open], [role="dialog"], [role="menu"], [role="listbox"]'
      ) as HTMLElement | null;
    }

    const scopeRoots: HTMLElement[] = [];

    if (activeOverlay) {
      scopeRoots.push(activeOverlay);
    } else if (overlays.length) {
      // fallback: last overlay in DOM (likely the top-most)
      scopeRoots.push(overlays[overlays.length - 1]);
    } else {
      // no overlays at all → whole document is the scope
      scopeRoots.push(document.body as HTMLElement);
    }

    // Also include ARIA-controlled popups from triggers inside the scope
    const popupRoots: HTMLElement[] = [];
    for (const root of scopeRoots) {
      const triggers = Array.from(
        root.querySelectorAll<HTMLElement>(
          "[aria-controls], [aria-haspopup]"
        )
      );
      for (const trigger of triggers) {
        const controlsId = trigger.getAttribute("aria-controls");
        if (!controlsId) continue;
        const popup = document.getElementById(controlsId) as HTMLElement | null;
        if (popup) {
          popupRoots.push(popup);
        }
      }
    }

    const allRoots = Array.from(new Set([...scopeRoots, ...popupRoots]));

    const clickableSelector =
  'button, [role="button"], a[href], [role="menuitem"], [role="link"], [role="tab"], [role="treeitem"], [tabindex]:not([tabindex="-1"])';


    const elementsSet = new Set<HTMLElement>();
    for (const root of allRoots) {
      root
        .querySelectorAll<HTMLElement>(clickableSelector)
        .forEach((el) => elementsSet.add(el));
    }

    const clickablesArr: {
      id: string;
      text: string;
      ariaLabel: string | null;
      title: string | null;
      href: string | null;
      bbox: BBox;
    }[] = [];

    let idx = 0;
    for (const el of elementsSet) {
      const htmlEl = el as HTMLElement;
      const rect = htmlEl.getBoundingClientRect();
      const visible = isVisible(htmlEl);
      const text = normalizeText(htmlEl.innerText || htmlEl.textContent || "");
      const ariaLabel = normalizeText(htmlEl.getAttribute("aria-label"));
      const title = normalizeText(htmlEl.getAttribute("title"));
      const href = (htmlEl as HTMLAnchorElement).href || null;

      if (!visible) continue;
      if (!text && !ariaLabel && !title && !href) continue;

      clickablesArr.push({
        id: `c${idx++}`,
        text,
        ariaLabel,
        title,
        href,
        bbox: [
          Math.round(rect.x),
          Math.round(rect.y),
          Math.round(rect.width),
          Math.round(rect.height),
        ],
      });
    }

    // Optional: dedupe by text+href+bbox
    const deduped: typeof clickablesArr = [];
    const seen = new Set<string>();
    for (const c of clickablesArr) {
      const key = [
        c.text,
        c.ariaLabel,
        c.title,
        c.href,
        c.bbox.join(","),
      ].join("|");
      if (seen.has(key)) continue;
      seen.add(key);
      deduped.push(c);
    }

    return deduped;
  });

  // 2) Score clickables against the goal keywords
  const clickableScores = rawClickables.map((el) => {
    const labelParts = [
      el.text,
      el.ariaLabel ?? "",
      el.title ?? "",
      el.href ?? "",
    ].join(" ");
    let score = scoreTextAgainstKeywords(labelParts, keywords);

    const lowerGoal = goal.toLowerCase();
    const lower = labelParts.toLowerCase();

    if (lowerGoal.includes("create")) {
      if (lower.includes("create") || lower.includes("new")) score += 3;
    }
    if (lowerGoal.includes("filter")) {
      if (lower.includes("filter") || lower.includes("search")) score += 3;
    }
    if (lowerGoal.includes("settings") || lowerGoal.includes("preference")) {
      if (lower.includes("settings") || lower.includes("preferences")) score += 3;
    }
    if (lowerGoal.includes("language")) {
      if (lower.includes("language") || lower.includes("locale")) score += 3;
    }

    const [, , w, h] = el.bbox as BBox;
    const area = w * h;
    if (area > 2000) score += 1;

    return { el, score };
  });

  // 3) Turn top-scoring clickables into CLICK actions
  clickableScores
    .sort((a, b) => b.score - a.score)
    .slice(0, maxActions)
    .forEach(({ el, score }) => {
      const rawText =
        el.text || el.ariaLabel || el.title || el.href || "";
      const clippedText = clip(rawText, 100);

      actions.push({
        kind: "click",
        elementId: el.id, // "cN" → must match parseElementIndex() expectations
        score,
        reason: `Clickable "${clippedText}" matched goal`,
        elementText: clippedText,
      });
    });

  // 4) SCROLL action as fallback when we don't have strong click candidates
  const maxClickScore = clickableScores.reduce(
    (acc, c) => Math.max(acc, c.score),
    0
  );
  if (maxClickScore < 3) {
    const viewport = page.viewportSize() || { width: 1280, height: 720 };
    actions.push({
      kind: "scroll",
      direction: "down",
      pixels: Math.round(viewport.height * 0.8),
      score: 1,
      reason: "No strong clickable match found; propose scrolling down",
    });
  }

  actions.sort((a, b) => b.score - a.score);
  return actions.slice(0, maxActions);
}


/**
 * Optional CLI/debug usage:
 * Typically called as part of runTask.ts.
 * Write a small harness (e.g. testBrowseAndCurate.ts) to debug standalone.
 */
if (require.main === module) {
  console.log(
    "browseAndCurate.ts is intended to be used by the main agent loop.\n" +
      "Use testBrowseAndCurate.ts if you want to debug this module independently."
  );
}