// src/actionExecutor.ts

import { Page, ElementHandle } from "playwright";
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
   elementHandle: ElementHandle<HTMLElement>,
   config: ActionExecutorConfig
 ): Promise<void> {
   if (!elementHandle) {
     throw new Error(`executeClick: missing ElementHandle for ${action.elementId}`);
   }
 
   const timeoutMs = config.actionTimeoutMs ?? 3000;
 
   if (config.debug) {
    try {
      const tag = await elementHandle.evaluate((el) => (el.tagName || "").toLowerCase());
      const text = await elementHandle.evaluate((el) => (el.innerText || "").trim());
      const attrs = await elementHandle.evaluate((el) =>
        Array.from(el.attributes).map((a) => `${a.name}="${a.value}"`)
      );
      console.log(
        `[ActionExecutor] CLICK on elementId=${action.elementId}\n` +
          `  - tag: <${tag}>\n` +
          `  - text: "${text}"\n` +
          `  - attrs: ${attrs.join(" ")}`
      );
     } catch (e) {
       if (config.debug) console.warn("[ActionExecutor] debug serialize element failed", e);
     }
   }

  try {
    await elementHandle.click({ timeout: timeoutMs } as any);
  } catch (err: any) {
    if (config.debug) {
      console.warn(`[ActionExecutor] Normal click failed, falling back to force click:`, err?.message);
    }
    await elementHandle.click({ timeout: timeoutMs, force: true } as any);
  }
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
   elementHandle: ElementHandle<HTMLElement>,
   inputValue: string | undefined,
   config: ActionExecutorConfig
 ): Promise<void> {
  if (!elementHandle) {
    throw new Error(`executeType: missing ElementHandle for ${action.elementId}`);
  }

  if (config.debug) {
    console.log(`[ActionExecutor] TYPE into elementId=${action.elementId} value="${inputValue}"`);
  }

  // Wait for the element to be attached/visible by attempting a simple evaluate
  try {
    await elementHandle.evaluate((el) => {
      // no-op to ensure element is still present
      return el.tagName;
    });
  } catch {
    throw new Error(`executeType: element for ${action.elementId} is not available`);
  }

  // Prefer ElementHandle.fill if available, otherwise focus + keyboard.type
  const timeoutMs = config.actionTimeoutMs ?? 3000;
  try {
    if (typeof (elementHandle as any).fill === "function") {
      await (elementHandle as any).fill(inputValue, { timeout: timeoutMs });
    } else {
      await elementHandle.click({ timeout: timeoutMs } as any);
      await elementHandle.focus();
      await page.keyboard.type(inputValue);
    }
  } catch (err: any) {
    throw new Error(`executeType: failed to input value: ${err?.message ?? String(err)}`);
  }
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
   elementHandle?: ElementHandle<HTMLElement>,
   inputValue?: string,
   config: ActionExecutorConfig = {}
 ): Promise<ExecutionResult> {
  try {
    // 1) Perform the action
    switch (action.kind) {
      case "click":
        if (!elementHandle) throw new Error("executeActionAndResnapshot: missing ElementHandle for click");
        await executeClick(page, action, elementHandle, config);
        break;
      case "type":
        if (!elementHandle) throw new Error("executeActionAndResnapshot: missing ElementHandle for type");
        await executeType(page, action, elementHandle, inputValue, config);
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
      await page.waitForLoadState("networkidle", { timeout: 1000 });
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
  elementHandle?: ElementHandle<HTMLElement>,
  inputValue?: string,
  config: ActionExecutorConfig = {}
): Promise<{ ok: boolean; error?: string }> {
  try {
    switch (action.kind) {
      case "click":
        if (!elementHandle) throw new Error("executeActionOnly: missing ElementHandle for click");
        await executeClick(page, action, elementHandle, config);
        break;
      case "type":
        if (!elementHandle) throw new Error("executeActionOnly: missing ElementHandle for type");
        await executeType(page, action, elementHandle, inputValue, config);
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
