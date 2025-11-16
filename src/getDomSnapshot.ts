import { Page } from "playwright";
import { waitForDomStable } from "./util/waitForDomStable";
import { DomSnapshot } from "./types";

/**
 * Take a DOM snapshot from the current page (visible area only).
 *
 * This runs mostly in the page context via page.evaluate, so it's independent
 * of any specific app. We just collect semantic info (text, roles, labels, etc.).
 */
export async function getDomSnapshot(page: Page): Promise<DomSnapshot> {

  await waitForDomStable(page, 3000, 30000);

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

if (require.main === module) {
  console.log(
    "getDomSnapshot.ts is intended to be used by the main agent loop.\n" +
      "Create a separate test file (e.g. testGetDomSnapshot.ts) to run it against a real page."
  );
}