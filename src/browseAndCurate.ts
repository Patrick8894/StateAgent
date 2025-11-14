// src/browseAndCurate.ts
import fs from "fs";
import path from "path";
import { chromium, Browser, BrowserContext, Page } from "playwright";
import {
  DomSnapshot,
  PlanStepContext,
  CandidateAction,
} from "./types";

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
 * Map a URL to a storageState path under ./auth using encodeURIComponent.
 * Example: "https://linear.app/foo" -> "auth/https%3A%2F%2Flinear.app%2Ffoo.json"
 */
function getStorageStatePathForUrl(url: string): string | null {
  const authDir = path.join(process.cwd(), "auth");
  const safeName = encodeURIComponent(url);
  const fullPath = path.join(authDir, `${safeName}.json`);

  if (fs.existsSync(fullPath)) {
    return fullPath;
  }
  return null;
}

/**
 * Launch a browser and open a page at the given URL.
 * If a saved login session exists in ./auth for this URL, it will be loaded.
 */
export async function createBrowserAndPage(
  config: BrowseConfig
): Promise<{ browser: Browser; page: Page }> {
  const browser = await chromium.launch({
    headless: config.headless ?? true,
  });

  const storageStatePath = getStorageStatePathForUrl(config.startUrl);
  let context: BrowserContext;

  if (storageStatePath) {
    console.log(
      `[createBrowserAndPage] Using saved storage state: ${storageStatePath}`
    );
    context = await browser.newContext({ storageState: storageStatePath });
  } else {
    context = await browser.newContext();
  }

  const page = await context.newPage();

  // Optional app-specific login hook (for cases without saved state)
  if (config.loginFn) {
    await config.loginFn(page);
  }

  await page.goto(config.startUrl, { waitUntil: "networkidle" });

  return { browser, page };
}

/**
 * Take a DOM snapshot from the current page (visible area only).
 *
 * This runs mostly in the page context via page.evaluate, so it's independent
 * of any specific app. We just collect semantic info (text, roles, labels, etc.).
 */
export async function getDomSnapshot(page: Page): Promise<DomSnapshot> {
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
      "button, [role='button'], a, [onclick], [tabindex], [role='menuitem']";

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

      // Filter out invisible or empty things
      if (!visible) return;
      if (!text && !ariaLabel && !title && !href) return;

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
      clickables: clickablesArr,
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

/**
 * Curate candidate actions for a given step and DOM snapshot.
 *
 * This is purely deterministic (no LLM). It:
 *  - scores clickables against the step goal keywords
 *  - creates click actions for the top-scoring elements
 *  - creates type actions for formValues if provided
 *  - adds a scroll action if no strong clickable candidates are found
 */
export function curateCandidateActions(
  planStep: PlanStepContext,
  snapshot: DomSnapshot,
  maxActions = 10
): CandidateAction[] {
  const successSignals = planStep.successSignals ?? [];
  const keywords = extractKeywords(planStep.goal, successSignals);

  const actions: CandidateAction[] = [];

  // 1) CLICK actions from clickables
  const clickableScores = snapshot.clickables.map((el) => {
    const labelParts = [
      el.text,
      el.ariaLabel ?? "",
      el.title ?? "",
      el.href ?? "",
    ].join(" ");
    let score = scoreTextAgainstKeywords(labelParts, keywords);

    // Bonus for common affordance words that align loosely with the goal
    const lower = labelParts.toLowerCase();
    if (planStep.goal.toLowerCase().includes("create")) {
      if (lower.includes("create") || lower.includes("new")) score += 3;
    }
    if (planStep.goal.toLowerCase().includes("filter")) {
      if (lower.includes("filter") || lower.includes("search")) score += 3;
    }
    if (planStep.goal.toLowerCase().includes("settings")) {
      if (lower.includes("settings") || lower.includes("preferences"))
        score += 3;
    }

    // Very tiny bonus for larger elements (likely primary buttons)
    const [, , w, h] = el.bbox;
    const area = w * h;
    if (area > 2000) score += 1;

    return { el, score };
  });

  clickableScores
    .sort((a, b) => b.score - a.score)
    .slice(0, maxActions)
    .forEach(({ el, score }) => {
      actions.push({
        kind: "click",
        elementId: el.id,
        score,
        reason: `Clickable "${el.text || el.ariaLabel || el.title || el.href}" matched goal`,
        elementText: el.text || el.ariaLabel || el.title || el.href || "",
      });
    });

  // 2) TYPE actions from formValues, if any
  if (planStep.formValues && Object.keys(planStep.formValues).length > 0) {
    for (const [fieldName, value] of Object.entries(planStep.formValues)) {
      const fieldKw = extractKeywords(fieldName);
      let best: { el: DomSnapshot["inputs"][number]; score: number } | null =
        null;

      for (const el of snapshot.inputs) {
        const labelParts = [
          el.label ?? "",
          el.placeholder ?? "",
          el.name ?? "",
        ].join(" ");
        const score = scoreTextAgainstKeywords(labelParts, fieldKw);
        if (!best || score > best.score) {
          best = { el, score };
        }
      }

      if (best && best.score > 0) {
        actions.push({
          kind: "type",
          elementId: best.el.id,
          value,
          score: best.score + 1, // slight bump
          reason: `Input "${best.el.label || best.el.placeholder || best.el.name}" matched field "${fieldName}"`,
          fieldLabel: best.el.label || best.el.placeholder || best.el.name || "",
        });
      }
    }
  }

  // 3) SCROLL action as fallback when we don't have strong click candidates
  const maxClickScore = clickableScores.reduce(
    (acc, c) => Math.max(acc, c.score),
    0
  );
  if (maxClickScore < 3) {
    actions.push({
      kind: "scroll",
      direction: "down",
      pixels: Math.round(snapshot.viewport.height * 0.8),
      score: 1,
      reason: "No strong clickable match found; propose scrolling down",
    });
  }

  // Sort final actions by score (desc) and truncate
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