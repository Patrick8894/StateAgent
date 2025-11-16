import fs from "fs";
import path from "path";
import {
  curateCandidateActions,
} from "../src/curateCandidateActions";
import { getDomSnapshot } from "../src/getDomSnapshot";
import { createBrowserAndPage, BrowseConfig } from "../src/createBrowserAndPage";
import {
  DomSnapshot,
  CandidateAction,
} from "../src/types";
import {
  summarizeSnapshot,
  snapshotSummaryToText,
} from "../src/snapshotSummary";
import { checkTaskCompletion } from "../src/checkTaskCompletion";
import {
  decideActionWithLLM,
  ChosenAction,
} from "../src/llmActionDecision";
import {
  executeActionAndResnapshot,
  ActionExecutorConfig,
} from "../src/actionExecutor";
import { ElementHandle } from "playwright";

async function main() {
  // const startUrl = "https://www.notion.so";
  // const taskGoal = "Change the appearance of notion to night mode"; // tweak as needed
  const startUrl = "https://linear.app";
  const taskGoal = "Update the notification settings so that we receive alerts whenever an active issue is added or when an issue is marked as canceled or completed."; // tweak as needed

  console.log("Running interactive agent lab on:", startUrl);
  console.log("Task goal:", taskGoal);
  console.log("--------------------------------------------------");

  const browseConfig: BrowseConfig = {
    startUrl,
    headless: false,
    loginFn: undefined,
  };

  const { browser, page } = await createBrowserAndPage(browseConfig);

  const screenshotsDir = path.join(process.cwd(), "debug-screenshots");
  if (!fs.existsSync(screenshotsDir)) {
    fs.mkdirSync(screenshotsDir, { recursive: true });
  }

  console.log("\n=== Interactive mode ===");
  console.log("Press:");
  console.log("  s → snapshot DOM + curate actions + take screenshot");
  console.log("  c → check if TASK is complete (LLM, using latest snapshot)");
  console.log("  d → ask LLM to choose next action (using latest snapshot)");
  console.log("  e → EXECUTE last LLM decision's primary action");
  console.log("  q → quit");
  console.log("Ctrl+C → quit");
  console.log("========================\n");

  const stdin = process.stdin;
  stdin.setRawMode?.(true);
  stdin.resume();
  stdin.setEncoding("utf8");

  let busy = false;
  let latestSnapshot: DomSnapshot | null = null;
  let latestCandidates: {actions: CandidateAction[]; elements: ElementHandle<HTMLElement>[]} = { actions: [], elements: [] };
  let lastDecision: ChosenAction | null = null;
  let executedActions: CandidateAction[] = [];

  async function handleSnapshot() {
    if (busy) {
      console.log("[info] Still processing last operation, please wait...");
      return;
    }
    busy = true;

    try {
      console.log("\n[s] Capturing snapshot & candidates...");

      const snapshot: DomSnapshot = await getDomSnapshot(page);
      latestSnapshot = snapshot;

      const candidates = await curateCandidateActions(taskGoal, page);
      latestCandidates = candidates;
      lastDecision = null; // invalidate previous decision since state changed

      const timestamp = new Date().toISOString().replace(/[:.]/g, "-");
      const screenshotPath = path.join(
        screenshotsDir,
        `snapshot-${timestamp}.png`
      );

      console.log("\n=== DOM Snapshot ===");
      console.log("URL:", snapshot.url);
      console.log("Headings:", snapshot.headings);
      console.log("Visible clickables:", snapshot.clickables.length);
      console.log("Visible inputs:", snapshot.inputs.length);
      console.log("Dialogs detected:", snapshot.dialogs.length);
      console.log("Fingerprint:", snapshot.structureFingerprint);
      console.log("Screenshot saved at:", screenshotPath);

      console.log("\n=== Curated Candidate Actions ===");
      if (!candidates.actions.length) {
        console.log("(no candidates)");
      } else {
        for (const c of candidates.actions) {
          if (c.kind === "click") {
            console.log(
              `• CLICK  → text="${c.elementText}" | reason=${c.reason}`
            );
          } else if (c.kind === "type") {
            console.log(
              `• TYPE   → value="${c.value}" into field with fieldLabel="${c.fieldLabel || "unknown"}" or ariaLabel="${c.ariaLabel || "unknown"}" | reason=${c.reason}`
            );
          } else if (c.kind === "scroll") {
            console.log(
              `• SCROLL → direction=${c.direction} ${c.pixels}px | reason=${c.reason}`
            );
          }
        }
      }

      console.log(
        "\n[done] Press 's' to capture again, 'c' to check completion, 'd' to ask for next action, 'e' to execute last decision, or 'q' to quit.\n"
      );
    } catch (err) {
      console.error("[error] Failed to capture snapshot:", err);
    } finally {
      busy = false;
    }
  }

  async function handleCheckCompletion() {
    if (busy) {
      console.log("[info] Still processing last operation, please wait...");
      return;
    }
    if (!latestSnapshot) {
      console.log("[info] No snapshot yet. Press 's' first.");
      return;
    }
    busy = true;

    try {
      console.log("\n[c] Checking task completion with latest snapshot...");

      const summary = summarizeSnapshot(latestSnapshot);
      const summaryText = snapshotSummaryToText(summary);

      console.log("\n[Summary for completion check]");
      console.log(summaryText);

      const screenshotBuffer = await page.screenshot({
        fullPage: true,
      });
      const screenshotBase64 = screenshotBuffer.toString("base64");

      const result = await checkTaskCompletion(taskGoal, summary, screenshotBase64, {
        model: "gpt-4.1",
      });

      console.log("\n=== Task Completion Result ===");
      console.log("Completed?", result.completed);
      console.log("Reasons:");
      for (const r of result.reasons) {
        console.log("  -", r);
      }
      console.log(
        "\n[done] Press 's' to update snapshot, 'd' for next action suggestion, 'e' to execute last decision, or 'q' to quit.\n"
      );
    } catch (err) {
      console.error("[error] Failed to check task completion:", err);
    } finally {
      busy = false;
    }
  }

  async function handleDecision() {
    if (busy) {
      console.log("[info] Still processing last operation, please wait...");
      return;
    }
    if (!latestSnapshot) {
      console.log("[info] No snapshot yet. Press 's' first.");
      return;
    }
    busy = true;

    try {
      console.log("\n[d] Asking LLM to choose next action...");

      const summary = summarizeSnapshot(latestSnapshot);
      const summaryText = snapshotSummaryToText(summary);

      console.log("\n[Summary for decision]");
      console.log(summaryText);

      const candidates =
        latestCandidates.actions.length > 0
          ? latestCandidates
          : await curateCandidateActions(taskGoal, page);

      if (!candidates.actions.length) {
        console.log("[info] No candidates available. Press 's' to re-snapshot.");
        return;
      }

      // console.log("\n[Candidates sent to LLM]");
      // candidates.forEach((c, idx) => {
      //   console.log(`  ${idx}.`, c);
      // });
      console.log("\nExecuted Actions So Far:");
      executedActions.forEach((a, idx) => {
        console.log(`  ${idx}.`, a);
      });

      const decision = await decideActionWithLLM(
        taskGoal,
        summary,
        candidates.actions,
        executedActions,
        {
          model: "gpt-4.1",
          maxCandidatesInPrompt: 40,
        }
      );

      lastDecision = decision;

      console.log("\n=== LLM Decision ===");
      console.log("Primary action:", candidates.actions[decision.primaryIndex]);
      console.log("Fallback action:", candidates.actions[decision.fallbackIndex]);
      console.log("Input value:", decision.inputValue ?? "(none)");
      console.log("Explanation:", decision.explanation);
      console.log(
        "\n[info] Press 'e' to EXECUTE the primary action, 's' to re-snapshot, or 'd' again to refresh the decision.\n"
      );
    } catch (err) {
      console.error("[error] Failed to get decision from LLM:", err);
    } finally {
      busy = false;
    }
  }

  async function handleExecute() {
    if (busy) {
      console.log("[info] Still processing last operation, please wait...");
      return;
    }
    if (!latestSnapshot) {
      console.log("[info] No snapshot yet. Press 's' first.");
      return;
    }
    if (!lastDecision) {
      console.log("[info] No LLM decision yet. Press 'd' first.");
      return;
    }
    busy = true;

    try {
      console.log("\n[e] Executing primary action from last LLM decision...");

      const executorCfg: ActionExecutorConfig = {
        debug: true,
        postActionWaitMs: 800,
        actionTimeoutMs: 3000,
      };

      const execResult = await executeActionAndResnapshot(
        page,
        latestCandidates.actions[lastDecision.primaryIndex],
        latestCandidates.elements[lastDecision.primaryIndex],
        lastDecision.inputValue ?? undefined,
        executorCfg
      );

      if (!execResult.ok) {
        console.error("[error] Execution failed:", execResult.error);
        return;
      }

      const newSnapshot = execResult.newSnapshot;
      if (!newSnapshot) {
        console.warn("[warn] No new snapshot returned after execution.");
        return;
      }

      latestSnapshot = newSnapshot;
      // Refresh candidates after the new state
      latestCandidates = await curateCandidateActions(taskGoal, page);

      if (lastDecision) {
        const chosenAction = latestCandidates.actions[lastDecision.primaryIndex];
        if (chosenAction.kind === "type") {
          (chosenAction as any).value = lastDecision.inputValue ?? "";
        }
        executedActions.push(chosenAction);
      }

      console.log("\n=== Post-Execution Snapshot Summary ===");
      const newSummary = summarizeSnapshot(latestSnapshot);
      console.log(snapshotSummaryToText(newSummary));

      console.log(
        "\n[done] Press 's' to capture a fresh snapshot, 'c' to check completion, 'd' to get a new decision, or 'e' again to execute the updated decision.\n"
      );
    } catch (err) {
      console.error("[error] Failed to execute action:", err);
    } finally {
      busy = false;
    }
  }

  async function cleanupAndExit(code = 0) {
    try {
      stdin.setRawMode?.(false);
      stdin.pause();
    } catch {
      // ignore
    }
    try {
      await browser.close();
    } catch {
      // ignore
    }
    process.exit(code);
  }

  stdin.on("data", async (key: string) => {
    if (key === "s") {
      await handleSnapshot();
    } else if (key === "c") {
      await handleCheckCompletion();
    } else if (key === "d") {
      await handleDecision();
    } else if (key === "e") {
      await handleExecute();
    } else if (key === "q") {
      console.log("\n[q] Quitting...");
      await cleanupAndExit(0);
    } else if (key === "\u0003") {
      // Ctrl+C
      console.log("\n[Ctrl+C] Quitting...");
      await cleanupAndExit(0);
    } else {
      // ignore other keys
    }
  });
}

main().catch((err) => {
  console.error("Error in interactive test run:", err);
  process.exit(1);
});
