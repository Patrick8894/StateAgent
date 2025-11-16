/**
 * Shared core types used across the agent.
 */

/** Logical ID used when we enumerate elements (c0, c1, i0, etc.) */
export type ElementId = string;

/**
 * Representation of a clickable element extracted from the DOM.
 */
export interface DomClickable {
  id: ElementId; // e.g. "c0", "c1"
  tag: string;
  role: string | null;
  text: string;
  ariaLabel: string | null;
  title: string | null;
  href: string | null;
  classes: string[];
  bbox: [number, number, number, number]; // [x, y, width, height]
  visible: boolean;
}

/**
 * Representation of an input/form control extracted from the DOM.
 */
export interface DomInput {
  id: ElementId; // e.g. "i0", "i1"
  tag: string;
  type: string | null;
  label: string | null;
  placeholder: string | null;
  name: string | null;
  value: string | null;
  bbox: [number, number, number, number];
  visible: boolean;
}

/**
 * Representation of a dialog/modal-like element.
 */
export interface DomDialog {
  id: ElementId; // e.g. "d0"
  title: string | null;
  text: string;
  bbox: [number, number, number, number];
}

/**
 * Full DOM snapshot for internal use (diffing, dataset, etc.).
 */
export interface DomSnapshot {
  url: string;
  viewport: { width: number; height: number; scrollY: number };
  headings: string[];
  clickables: DomClickable[];
  inputs: DomInput[];
  dialogs: DomDialog[];
  structureFingerprint: string;
}

/**
 * Candidate UI actions derived deterministically from the DOM snapshot.
 * These are fed to an LLM for selecting the single next action to execute.
 */
export type CandidateAction =
  | {
      kind: "click";
      elementId: ElementId;
      reason?: string;
      elementText?: string;
    }
  | {
      kind: "type";
      elementId: ElementId;
      value: string;
      reason?: string;
      fieldLabel?: string;
      ariaLabel?: string;
    }
  | {
      kind: "scroll";
      direction: "up" | "down";
      pixels: number;
      reason?: string;
    };

/**
 * A compact, LLM-friendly summary of the DOM snapshot.
 * This is what you'll pass (along with candidates) to the LLM
 * for action selection.
 */
export interface SnapshotSummary {
  /** Current URL of the page */
  url: string;

  /** Top-level headings visible on the page (deduped, truncated) */
  headings: string[];

  /** Whether any modal/dialog-like element is visible */
  hasModal: boolean;

  /** Basic info about visible dialogs/modals, if any */
  dialogs: Array<{
    title: string | null;
    textSnippet: string;
  }>;

  /** Labels/text for the most important button-like clickables */
  primaryButtons: string[];

  /** Other clickable texts (links, menu items, etc.) */
  otherClickables: string[];

  /** Inputs we might type into */
  inputs: Array<{
    id: string;
    label: string | null;
    placeholder: string | null;
    type: string | null;
  }>;
}
