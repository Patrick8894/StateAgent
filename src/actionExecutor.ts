// src/actionExecutor.ts

import { Page } from "playwright";
import { CandidateAction, DomSnapshot } from "./types";
import { getDomSnapshot } from "./browseAndCurate";

/**
 * Configuration for how we execute actions.
 */
export interface ActionExecutorConfig {
  /**
   * How long to wait after the action (ms) for the UI to settle,
   * in addition to a short load-state wait.
   */
  postActionWaitMs?: number;

  /**
   * Timeout for clicking/typing actions (ms).
   */
  actionTimeoutMs?: number;

  /**
   * Log debug info to console.
   */
  debug?: boolean;
}

/**
 * Result of executing a single action.
 */
export interface ExecutionResult {
  /** The action we attempted. */
  actionTried: CandidateAction;

  /** Whether the action was executed without error. */
  ok: boolean;

  /** If !ok, an error message. */
  error?: string;

  /** Snapshot of the page after the action (if we got that far). */
  newSnapshot?: DomSnapshot;
}

/**
 * Internal helper to parse an index from an elementId like "c0", "i3", etc.
 */
function parseElementIndex(elementId: string): number | null {
  const match = elementId.match(/^[a-zA-Z]+(\d+)$/);
  if (!match) return null;
  const idx = Number(match[1]);
  return Number.isFinite(idx) ? idx : null;
}

/**
 * Execute a CLICK action.
 *
 * We reconstruct the locator using the same rough selection strategy
 * as in getDomSnapshot: all "clickable" elements in DOM order.
 *
 * Note: This is an approximation — DOM may have changed slightly, but
 * for the MVP, it's usually good enough if we execute shortly after snapshot.
 */
async function executeClick(
  page: Page,
  action: Extract<CandidateAction, { kind: "click" }>,
  config: ActionExecutorConfig
): Promise<void> {
  const index = parseElementIndex(action.elementId);
  if (index === null) {
    throw new Error(`Invalid elementId for click: "${action.elementId}"`);
  }

  const clickableSelector =
    "button, [role='button'], a, [onclick], [tabindex], [role='menuitem']";

  const locator = page.locator(clickableSelector).nth(index);

  if (config.debug) {
    console.log(
      `[ActionExecutor] CLICK on elementId=${action.elementId} (index=${index})`
    );
  }

  await locator.waitFor({
    state: "visible",
    timeout: config.actionTimeoutMs ?? 5000,
  });

  await locator.click({ timeout: config.actionTimeoutMs ?? 5000 });
}

/**
 * Execute a TYPE action.
 *
 * We reconstruct the locator using all inputs in DOM order, similarly
 * to how getDomSnapshot enumerates inputs.
 */
async function executeType(
  page: Page,
  action: Extract<CandidateAction, { kind: "type" }>,
  config: ActionExecutorConfig
): Promise<void> {
  const index = parseElementIndex(action.elementId);
  if (index === null) {
    throw new Error(`Invalid elementId for type: "${action.elementId}"`);
  }

  const inputSelector = "input, textarea, select";

  const locator = page.locator(inputSelector).nth(index);

  if (config.debug) {
    console.log(
      `[ActionExecutor] TYPE into elementId=${action.elementId} (index=${index}) value="${action.value}"`
    );
  }

  await locator.waitFor({
    state: "visible",
    timeout: config.actionTimeoutMs ?? 5000,
  });

  // Click to focus, then fill
  await locator.click({ timeout: config.actionTimeoutMs ?? 5000 });
  await locator.fill(action.value, {
    timeout: config.actionTimeoutMs ?? 5000,
  });
}

/**
 * Execute a SCROLL action.
 */
async function executeScroll(
  page: Page,
  action: Extract<CandidateAction, { kind: "scroll" }>,
  config: ActionExecutorConfig
): Promise<void> {
  const direction = action.direction === "down" ? 1 : -1;
  const pixels = action.pixels;

  if (config.debug) {
    console.log(
      `[ActionExecutor] SCROLL ${action.direction} by ${pixels}px`
    );
  }

  await page.evaluate(
    ([dir, px]) => {
      window.scrollBy(0, dir * px);
    },
    [direction, pixels] as const
  );
}

/**
 * Execute a single CandidateAction on the given Playwright page, then
 * capture a new DomSnapshot.
 *
 * - Executes click/type/scroll.
 * - Waits briefly for network/DOM to settle.
 * - Returns an ExecutionResult including the new snapshot (if successful).
 */
export async function executeActionAndResnapshot(
  page: Page,
  action: CandidateAction,
  config: ActionExecutorConfig = {}
): Promise<ExecutionResult> {
  try {
    // 1) Perform the action
    switch (action.kind) {
      case "click":
        await executeClick(page, action, config);
        break;
      case "type":
        await executeType(page, action, config);
        break;
      case "scroll":
        await executeScroll(page, action, config);
        break;
      default:
        throw new Error(`Unsupported action kind: ${(action as any).kind}`);
    }

    // 2) Wait a bit for things to settle
    try {
      // Try a short network idle wait (ignore failures)
      await page.waitForLoadState("networkidle", { timeout: 3000 });
    } catch {
      // ignore timeouts here — many SPAs keep long-lived connections
    }

    if (config.postActionWaitMs && config.postActionWaitMs > 0) {
      await page.waitForTimeout(config.postActionWaitMs);
    }

    // 3) Capture a new DOM snapshot
    const newSnapshot = await getDomSnapshot(page);

    return {
      actionTried: action,
      ok: true,
      newSnapshot,
    };
  } catch (err: any) {
    const message =
      err && typeof err.message === "string"
        ? err.message
        : String(err);

    if (config.debug) {
      console.error("[ActionExecutor] Error executing action:", message);
    }

    return {
      actionTried: action,
      ok: false,
      error: message,
      newSnapshot: undefined,
    };
  }
}

/**
 * Optional convenience: execute an action WITHOUT taking a snapshot.
 * This can be useful if you want tighter control of when snapshots happen.
 */
export async function executeActionOnly(
  page: Page,
  action: CandidateAction,
  config: ActionExecutorConfig = {}
): Promise<{ ok: boolean; error?: string }> {
  try {
    switch (action.kind) {
      case "click":
        await executeClick(page, action, config);
        break;
      case "type":
        await executeType(page, action, config);
        break;
      case "scroll":
        await executeScroll(page, action, config);
        break;
      default:
        throw new Error(`Unsupported action kind: ${(action as any).kind}`);
    }

    return { ok: true };
  } catch (err: any) {
    const message =
      err && typeof err.message === "string"
        ? err.message
        : String(err);

    if (config.debug) {
      console.error("[ActionExecutor] Error executing action:", message);
    }

    return { ok: false, error: message };
  }
}

/**
 * Optional: tiny self-test placeholder.
 * You can wire this up later to call executeActionAndResnapshot with a real page.
 */
if (require.main === module) {
  console.log(
    "actionExecutor.ts is intended to be used by the main control loop.\n" +
      "Create a separate test file (e.g. testActionExecutor.ts) to run it against a real page."
  );
}
