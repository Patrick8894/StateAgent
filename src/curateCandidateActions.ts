import { Page, ElementHandle } from "playwright";
import {
  CandidateAction,
} from "./types";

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
 *  - adds a scroll action if no strong clickable matches are found
 *
 * Note: this variant does NOT yet create TYPE actions (no formValues here).
 */
 export async function curateCandidateActions(
   goal: string,
   page: Page,
   maxActions = 100
 ): Promise<{
   actions: CandidateAction[];
   elements: ElementHandle<HTMLElement>[]; // element handles in the same order as actions
 }> {
  const actions: CandidateAction[] = [];

  // 1) Gather clickables & inputs inside the current interactive scope in the page.
  // Return the actual elements (deduped & ordered) from the page context.
  const elementsHandle = await page.evaluateHandle(() => {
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
      scopeRoots.push(overlays[overlays.length - 1]);
    } else {
      scopeRoots.push(document.body as HTMLElement);
    }

    const popupRoots: HTMLElement[] = [];
    for (const root of scopeRoots) {
      const triggers = Array.from(
        root.querySelectorAll<HTMLElement>("[aria-controls], [aria-haspopup]")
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
    const inputSelector = "input, textarea, select, [contenteditable=\"true\"], [role=\"textbox\"]";

    // Collect elements matching either selector in DOM order across scope roots.
    const collected: Element[] = [];
    const seen = new Set<Element>();
    for (const root of allRoots) {
      const nodes = Array.from(root.querySelectorAll(`${clickableSelector}, ${inputSelector}`));
      for (const n of nodes) {
        if (seen.has(n)) continue;
        seen.add(n);
        collected.push(n);
      }
    }

    console.log(`[curateCandidateActions] Collected ${collected.length} interactive elements from scope`);

    // Filter/normalize:
    // - Keep visible elements
    // - For inputs: include regardless of text
    // - For clickables: include if they have any accessible label/text/href/title/aria-label
    const result: Element[] = [];
    for (const el of collected) {
      if (!isVisible(el)) continue;

      const tag = (el as HTMLElement).tagName.toLowerCase();
      const isInput = tag === "input" || tag === "textarea" || tag === "select";

      if (isInput) {
        result.push(el);
        continue;
      }

      // clickable: minimal label check (don't require bounding box or heavy heuristics)
      const text = normalizeText((el as HTMLElement).innerText || (el as HTMLElement).textContent || "");
      const ariaLabel = normalizeText((el as HTMLElement).getAttribute && (el as HTMLElement).getAttribute("aria-label"));
      const title = normalizeText((el as HTMLElement).getAttribute && (el as HTMLElement).getAttribute("title"));
      const href = (el as HTMLAnchorElement).href || null;

      if (!text && !ariaLabel && !title && !href) continue;

      result.push(el);
    }

    return result;
  });

  // Convert the JS array handle into ElementHandle<HTMLElement>[] preserving order.
  const props = await elementsHandle.getProperties();
  // dispose the container handle early
  await elementsHandle.dispose();

  const elementHandles: ElementHandle<HTMLElement>[] = [];
  for (const h of props.values()) {
    const el = h.asElement();
    if (el) {
      elementHandles.push(el as ElementHandle<HTMLElement>);
    } else {
      // not an element (shouldn't happen) — dispose the handle
      await h.dispose();
    }
  }

  // 2) Turn each element handle into a deterministic action (preserve order).
  //    Mix of click and type actions. elementId uses a unified "e{index}" so index -> elementHandles[index].
  for (let i = 0; i < Math.min(elementHandles.length, maxActions); i++) {
    const elHandle = elementHandles[i];

    // Inspect basic info to decide action kind and readable descriptor.
    const info = await elHandle.evaluate((htmlEl: HTMLElement) => {
      const normalizeText = (t: string | null | undefined) =>
        (t || "").replace(/\s+/g, " ").trim();
      const tag = htmlEl.tagName.toLowerCase();
      const role = (htmlEl.getAttribute && htmlEl.getAttribute("role")) || "";
      const isContentEditable = !!(htmlEl as HTMLElement).isContentEditable;
      const isInput =
        tag === "input" ||
        tag === "textarea" ||
        tag === "select" ||
        isContentEditable ||
        role === "textbox";
      // Try to extract a field label for inputs
      let fieldLabel: string | null = null;
      if (isInput) {
        const id = htmlEl.getAttribute("id");
        if (id) {
          const label = document.querySelector(`label[for="${id}"]`);
          if (label) fieldLabel = normalizeText(label.textContent);
        }
        if (!fieldLabel) {
          const parentLabel = htmlEl.closest("label");
          if (parentLabel) fieldLabel = normalizeText(parentLabel.textContent);
        }
        const placeholder = normalizeText(htmlEl.getAttribute("placeholder"));
        if (!fieldLabel && placeholder) fieldLabel = placeholder;
      }
      const text = normalizeText(htmlEl.innerText || htmlEl.textContent || "");
      const ariaLabel = normalizeText(htmlEl.getAttribute("aria-label"));
      const title = normalizeText(htmlEl.getAttribute("title"));
      const href = (htmlEl as HTMLAnchorElement).href || null;
      const inputType = (htmlEl.getAttribute && htmlEl.getAttribute("type")) || null;
      return {
        tag,
        isInput,
        text,
        ariaLabel,
        title,
        href,
        fieldLabel,
        inputType,
      };
    });

    if (info.isInput) {
      // If this is a checkbox input, represent it as a click/toggle action
      if (info.tag === "input" && (info.inputType || "").toLowerCase() === "checkbox") {
        actions.push({
          kind: "click",
          elementId: `e${i}`,
          reason: info.fieldLabel ? `Toggle checkbox "${info.fieldLabel}"` : `Toggle checkbox`,
          elementText: info.fieldLabel ?? info.ariaLabel ?? info.title ?? undefined,
        });
      } else {
        actions.push({
          kind: "type",
          elementId: `e${i}`,
          value: "", // placeholder — actual value should be set by planner/LLM when choosing to type
          reason: info.fieldLabel ? `Type into field "${info.fieldLabel}"` : `Type into ${info.tag}`,
          fieldLabel: info.fieldLabel ?? undefined,
          ariaLabel: info.ariaLabel ?? undefined,
        });
      }
    } else {
      const rawText = info.text || info.ariaLabel || info.title || info.href || "";
      const clippedText = clip(rawText, 100);
      actions.push({
        kind: "click",
        elementId: `e${i}`,
        reason: `Clickable "${clippedText}"`,
        elementText: clippedText,
      });
    }
  }

   // 3) If no interactive elements found, propose a scroll action as fallback
  if (elementHandles.length === 0) {
     const viewport = page.viewportSize() || { width: 1280, height: 720 };
     actions.push({
       kind: "scroll",
       direction: "down",
       pixels: Math.round(viewport.height * 0.8),
       reason: "No interactive elements found; propose scrolling down",
     });
   }

   return {
     actions: actions.slice(0, maxActions),
     elements: elementHandles.slice(0, maxActions),
   };
 }

/**
 * Optional CLI/debug usage:
 * Typically called as part of runTask.ts.
 * Write a small harness (e.g. testBrowseAndCurate.ts) to debug standalone.
 */
if (require.main === module) {
  console.log(
    "curateCandidateActions.ts is intended to be used by the main agent loop.\n" +
      "Create a separate test file (e.g. testCurateCandidateActions.ts) to run it against a real page."
  );
}