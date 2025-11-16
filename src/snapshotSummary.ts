// src/snapshotSummary.ts
import { DomSnapshot, SnapshotSummary } from "./types";

/**
 * Utility: normalize and dedupe strings while preserving order.
 */
function normalizeAndDedupe(
  items: (string | null | undefined)[],
  {
    max = 10,
    minLength = 1,
  }: { max?: number; minLength?: number } = {}
): string[] {
  const seen = new Set<string>();
  const result: string[] = [];

  for (const raw of items) {
    if (!raw) continue;
    const normalized = raw.replace(/\s+/g, " ").trim();
    if (normalized.length < minLength) continue;
    const lower = normalized.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    result.push(normalized);
    if (result.length >= max) break;
  }

  return result;
}

/**
 * Utility: create a short snippet from a longer text.
 */
function makeSnippet(text: string | null | undefined, maxLen = 120): string {
  if (!text) return "";
  const normalized = text.replace(/\s+/g, " ").trim();
  if (normalized.length <= maxLen) return normalized;
  return normalized.slice(0, maxLen - 3) + "...";
}

/**
 * Summarize a full DomSnapshot into a compact SnapshotSummary suitable
 * for LLM prompts.
 */
export function summarizeSnapshot(snapshot: DomSnapshot): SnapshotSummary {
  const { url, headings, clickables, inputs, dialogs } = snapshot;

  // 1) Headings: keep top N, deduped
  const headingSummary = normalizeAndDedupe(headings, {
    max: 8,
    minLength: 2,
  });

  // 2) Dialogs / modals
  const hasModal = dialogs.length > 0;
  const dialogSummaries = dialogs.slice(0, 10).map((d) => ({
    title: d.title,
    textSnippet: makeSnippet(d.text, 160),
  }));

  // 3) Partition clickables into "primary buttons" vs "other clickables"
  const primaryButtonCandidates: string[] = [];
  const otherClickableCandidates: string[] = [];

  for (const el of clickables) {
    const labelParts = [
      el.text,
      el.ariaLabel ?? "",
      el.title ?? "",
      el.href ?? "",
    ].join(" ");
    const label = labelParts.replace(/\s+/g, " ").trim();
    if (!label) continue;

    const tag = el.tag.toLowerCase();
    const role = (el.role || "").toLowerCase();
    const [, , w, h] = el.bbox;
    const area = w * h;

    const looksLikeButton =
      tag === "button" ||
      role === "button" ||
      role === "menuitem" ||
      (area > 1500 && label.length < 40); // big, short text

    if (looksLikeButton) {
      primaryButtonCandidates.push(label);
    } else {
      otherClickableCandidates.push(label);
    }
  }

  const primaryButtons = normalizeAndDedupe(primaryButtonCandidates, {
    max: 50,
    minLength: 2,
  });

  const otherClickables = normalizeAndDedupe(otherClickableCandidates, {
    max: 50,
    minLength: 2,
  });

  // 4) Inputs: small structural info for step completion + action selection
  const inputSummaries = inputs.slice(0, 50).map((input) => ({
    id: input.id,
    label: input.label ?? null,
    placeholder: input.placeholder ?? null,
    type: input.type ?? null,
  }));

  const summary: SnapshotSummary = {
    url,
    headings: headingSummary,
    hasModal,
    dialogs: dialogSummaries,
    primaryButtons,
    otherClickables,
    inputs: inputSummaries,
  };

  return summary;
}

/**
 * Optional helper to produce a natural-language description from a SnapshotSummary.
 */
export function snapshotSummaryToText(summary: SnapshotSummary): string {
  const parts: string[] = [];

  parts.push(`URL: ${summary.url}`);

  if (summary.headings.length) {
    parts.push(`Headings: ${summary.headings.join(" | ")}`);
  }

  if (summary.hasModal && summary.dialogs.length) {
    const dlgTitles = summary.dialogs
      .map((d) => d.title || makeSnippet(d.textSnippet, 40))
      .join(" | ");
    parts.push(`Modal/dialogs open: ${dlgTitles}`);
  }

  if (summary.primaryButtons.length) {
    parts.push(
      `Primary buttons: ${summary.primaryButtons
        .slice(0, 50)
        .join(" | ")}`
    );
  }

  if (summary.otherClickables.length) {
    parts.push(
      `Other clickables: ${summary.otherClickables.slice(0, 50).join(" | ")}`
    );
  }

  if (summary.inputs.length) {
    const inputLabels = summary.inputs
      .map((i) => i.label || i.placeholder || i.type || i.id)
      .filter(Boolean)
      .slice(0, 50);
    if (inputLabels.length) {
      parts.push(`Inputs: ${inputLabels.join(" | ")}`);
    }
  }

  return parts.join("\n");
}

/**
 * Optional CLI/debug usage:
 * This module is typically used by the main agent loop.
 * You can write a small test harness (e.g., testSnapshotSummary.ts)
 * if you want to debug locally with a fake DomSnapshot.
 */
if (require.main === module) {
  console.log(
    "snapshotSummary.ts is intended to be used by the main agent loop.\n" +
      "Create a separate test file (e.g. testSnapshotSummary.ts) to debug locally."
  );
}
