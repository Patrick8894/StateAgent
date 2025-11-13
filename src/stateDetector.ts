// src/stateDetector.ts

import { DomSnapshot } from "./types";

export type StateType = "page" | "modal" | "form" | "success" | "other";

export interface StateChangeResult {
  /** Is this a new, meaningful UI state worth capturing? */
  isNewState: boolean;

  /** Best guess of what kind of state this is. */
  stateType: StateType;

  /**
   * Human-readable reasons for why this was classified as a new state
   * and given this stateType.
   */
  reasons: string[];

  /** Optional: previous fingerprint for debugging/diffing. */
  prevFingerprint?: string | null;

  /** Current fingerprint for debugging/diffing. */
  currFingerprint: string;

  /** Was there a URL change between previous and current snapshots? */
  urlChanged: boolean;

  /** Did any dialogs/modal-like elements appear? */
  modalAppeared: boolean;

  /** Approximate change in number of visible inputs. */
  inputCountDelta: number;
}

/**
 * Utility: check if some "success-ish" phrase appeared
 * in current headings or dialogs (often used for success toasts or banners).
 */
function detectSuccessKeywords(curr: DomSnapshot, prev: DomSnapshot | null) {
  const successKeywords = [
    "success",
    "successful",
    "saved",
    "created",
    "updated",
    "completed",
    "done",
    "added",
  ];

  const lowerIncludesKeyword = (text: string) => {
    const lower = text.toLowerCase();
    return successKeywords.some((kw) => lower.includes(kw));
  };

  // Only look at "new" texts (avoid over-triggering on static chrome)
  const currHeadings = curr.headings || [];
  const prevHeadings = prev?.headings || [];
  const newHeadings = currHeadings.filter(
    (h) => !prevHeadings.includes(h)
  );

  const currDialogTexts = curr.dialogs.map((d) => d.text || "");
  const prevDialogTexts = prev?.dialogs.map((d) => d.text || "") ?? [];
  const newDialogTexts = currDialogTexts.filter(
    (t) => !prevDialogTexts.includes(t)
  );

  const anyNewHeadingSuccess = newHeadings.some((h) =>
    lowerIncludesKeyword(h)
  );
  const anyNewDialogSuccess = newDialogTexts.some((t) =>
    lowerIncludesKeyword(t)
  );

  return anyNewHeadingSuccess || anyNewDialogSuccess;
}

/**
 * Detect whether the transition from prevSnapshot -> currSnapshot
 * constitutes a new, meaningful UI state, and classify it.
 *
 * This is deterministic (no LLM). It uses heuristics on:
 * - URL changes
 * - dialogs appearing/disappearing
 * - significant changes in input count (e.g., form opening)
 * - structureFingerprint change
 * - success keywords in headings/dialogs (e.g., toast/snackbar)
 */
export function detectStateChange(
  prevSnapshot: DomSnapshot | null,
  currSnapshot: DomSnapshot
): StateChangeResult {
  const reasons: string[] = [];
  let isNewState = false;
  let stateType: StateType = "other";

  const prevUrl = prevSnapshot?.url ?? null;
  const currUrl = currSnapshot.url;

  const urlChanged = !!prevSnapshot && prevUrl !== currUrl;

  const prevDialogsCount = prevSnapshot?.dialogs.length ?? 0;
  const currDialogsCount = currSnapshot.dialogs.length;

  const modalAppeared =
    prevDialogsCount === 0 && currDialogsCount > 0;

  const prevInputsCount = prevSnapshot?.inputs.length ?? 0;
  const currInputsCount = currSnapshot.inputs.length;
  const inputCountDelta = currInputsCount - prevInputsCount;

  const prevFingerprint = prevSnapshot?.structureFingerprint ?? null;
  const currFingerprint = currSnapshot.structureFingerprint;

  const fingerprintChanged =
    !!prevSnapshot && prevFingerprint !== currFingerprint;

  // 0) Initial state: if there is no previous snapshot, always treat as new.
  if (!prevSnapshot) {
    isNewState = true;
    stateType = currDialogsCount > 0 ? "modal" : "page";
    reasons.push("Initial snapshot (no previous state to compare).");
    if (currDialogsCount > 0) {
      reasons.push("At least one dialog/modal is visible.");
    }
  } else {
    // 1) URL change → new page state
    if (urlChanged) {
      isNewState = true;
      stateType = "page";
      reasons.push(
        `URL changed from "${prevUrl}" to "${currUrl}".`
      );
    }

    // 2) Modal/dialog appearance → modal state
    if (modalAppeared) {
      isNewState = true;
      stateType = "modal";
      reasons.push(
        `Dialogs count increased from ${prevDialogsCount} to ${currDialogsCount} (modal appeared).`
      );
    }

    // 3) Large increase in input count → likely new form state
    const INPUT_DELTA_THRESHOLD = 3;
    if (inputCountDelta >= INPUT_DELTA_THRESHOLD) {
      isNewState = true;
      // Don't override "page" or "modal" if they already triggered:
      if (stateType === "other") {
        stateType = "form";
      }
      reasons.push(
        `Visible inputs increased from ${prevInputsCount} to ${currInputsCount} (form expanded).`
      );
    }

    // 4) Structure fingerprint difference → some significant layout/content change
    if (fingerprintChanged) {
      // Only mark new state if nothing else has triggered yet
      if (!isNewState) {
        isNewState = true;
        if (stateType === "other") {
          stateType = "page";
        }
      }
      reasons.push(
        `Structure fingerprint changed from "${prevFingerprint}" to "${currFingerprint}".`
      );
    }

    // 5) Success keywords in newly visible headings or dialogs → success state
    const successDetected = detectSuccessKeywords(
      currSnapshot,
      prevSnapshot
    );
    if (successDetected) {
      isNewState = true;
      stateType = "success"; // success takes precedence over others
      reasons.push(
        "Detected success-related keywords in new headings or dialogs."
      );
    }
  }

  // If after all heuristics nothing triggered, it's not a meaningful new state.
  if (!isNewState) {
    reasons.push(
      "No significant URL, modal, input-count, or fingerprint changes detected."
    );
  }

  const result: StateChangeResult = {
    isNewState,
    stateType,
    reasons,
    prevFingerprint,
    currFingerprint,
    urlChanged,
    modalAppeared,
    inputCountDelta,
  };

  return result;
}

/**
 * Optional: tiny helper to decide if we should capture this state
 * (e.g. save screenshot + metadata).
 *
 * You might choose to ignore states that are "other" and very small changes.
 */
export function shouldCaptureState(change: StateChangeResult): boolean {
  if (!change.isNewState) return false;

  // Capture all page/modal/form/success states
  if (
    change.stateType === "page" ||
    change.stateType === "modal" ||
    change.stateType === "form" ||
    change.stateType === "success"
  ) {
    return true;
  }

  // For "other", be conservative: only capture if fingerprint changed
  // or URL changed (which should already be "page" usually).
  if (change.urlChanged) return true;
  if (change.prevFingerprint !== change.currFingerprint) return true;

  return false;
}

/**
 * Optional CLI/debug usage:
 * You'd typically integrate this into your main run loop rather than run standalone.
 */
if (require.main === module) {
  console.log(
    "stateDetector.ts is intended to be used by the main agent loop.\n" +
      "Write a small test harness here if you want to debug locally."
  );
}
