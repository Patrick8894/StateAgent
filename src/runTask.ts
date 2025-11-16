import { Browser, Page, BrowserContext } from "playwright";
import fs from "fs";
import path from "path";
import {
  curateCandidateActions,
} from "./curateCandidateActions";
import { getDomSnapshot } from "./getDomSnapshot";
import { createBrowserAndPage } from "./createBrowserAndPage";

import {
  summarizeSnapshot,
  snapshotSummaryToText,
} from "./snapshotSummary";

import { decideActionWithLLM } from "./llmActionDecision";

import {
  executeActionAndResnapshot,
  ActionExecutorConfig,
} from "./actionExecutor";

import {
  detectStateChange,
  shouldCaptureState,
} from "./stateDetector";

import { writeStateToDataset } from "./datasetWriter";

import {
  checkTaskCompletion,
} from "./checkTaskCompletion";
import { CandidateAction } from "./types";

interface RunConfig {
  maxIterations: number;
  model: string;
  headless: boolean;
  datasetDir: string;
  debug: boolean;
}

interface TaskRunReport {
  app: string;
  taskId: string;
  taskText: string;
  completed: boolean;
  iterations: number;
  reasons: string[];
}

function makeTaskId(app: string, taskText: string): string {
  const slug = taskText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${app.toLowerCase()}_${slug || "task"}`;
}

export async function runTask(
  app: string,
  startUrl: string,
  taskText: string,
  cfg?: Partial<RunConfig>
): Promise<TaskRunReport> {
  const config: RunConfig = {
    maxIterations: cfg?.maxIterations ?? 12,
    model: cfg?.model ?? "gpt-4.1",
    headless: cfg?.headless ?? false,
    datasetDir: cfg?.datasetDir ?? "dataset",
    debug: cfg?.debug ?? true,
  };

  console.log("==================================================");
  console.log(`App:       ${app}`);
  console.log(`Start URL: ${startUrl}`);
  console.log(`Task:      ${taskText}`);
  console.log("==================================================\n");

  const taskId = makeTaskId(app, taskText);

  let browser: Browser | null = null;
  let page: Page | null = null;
  let context: BrowserContext | null = null;

  try {
    const created = await createBrowserAndPage({
      startUrl,
      headless: config.headless,
      loginFn: undefined,
    });

    browser = created.browser;
    page = created.page;
    context = created.context;

    let snapshot = await getDomSnapshot(page);

    let executedActions: CandidateAction[] = [];

    await writeStateToDataset({
          taskId,
          action: null,
          snapshot: snapshot,
          change: null,
          page,
          config: {
            baseDir: config.datasetDir,
            debug: config.debug,
            saveModalCrop: true,
          },
        });

    for (let iter = 1; iter <= config.maxIterations; iter++) {
      console.log(
        `\n=============================\n` +
          `Iteration ${iter}/${config.maxIterations}\n` +
          `=============================\n`
      );

      // 1. Summarize snapshot
      const summary = summarizeSnapshot(snapshot);
      if (config.debug) {
        console.log("[Summary]");
        console.log(snapshotSummaryToText(summary));
      }

      let screenshotBuffer = await page.screenshot({
        fullPage: true,
      });
      let screenshotBase64 = screenshotBuffer.toString("base64");

      // 2. Check task completion
      const completion = await checkTaskCompletion(taskText, summary, screenshotBase64,{
        model: config.model,
      });

      console.log("\n[Task Completion Check]");
      console.log("Completed?", completion.completed);
      console.log("Reasons:", completion.reasons);

      if (completion.completed) {
        console.log(`\n🎉 TASK COMPLETED in ${iter} iterations!`);
        return {
          app,
          taskId,
          taskText,
          completed: true,
          iterations: iter,
          reasons: completion.reasons,
        };
      }

      // 3. Curate candidates
      const candidates = await curateCandidateActions(taskText, page);

      if (!candidates.actions.length) {
        console.warn("No candidate actions found. Ending early.");
        return {
          app,
          taskId,
          taskText,
          completed: false,
          iterations: iter,
          reasons: ["No candidate actions; stuck"],
        };
      }

      if (config.debug) {
        console.log("\n[Candidates]");
        candidates.actions.forEach((c, idx) => {
          console.log(`  ${idx}.`, c);
        });

        console.log("\nExecuted Actions So Far:");
        executedActions.forEach((a, idx) => {
          console.log(`  ${idx}.`, a);
        });
      }

      // 4. LLM chooses action
      const decision = await decideActionWithLLM(
        taskText,          // global task goal
        summary,
        candidates.actions,
        executedActions,
        {
          model: config.model,
          maxCandidatesInPrompt: 100,
        }
      );

      if (config.debug) {
        console.log("\n[LLM Decision]");
        console.log(decision);
      }

      const executorCfg: ActionExecutorConfig = {
        debug: config.debug,
        postActionWaitMs: 500,
        actionTimeoutMs: 3000,
      };

      // 5. Execute action
      const exec = await executeActionAndResnapshot(
        page,
        candidates.actions[decision.primaryIndex],
        candidates.elements[decision.primaryIndex],
        decision.inputValue ?? undefined,
        executorCfg
      );

      if (!exec.ok) {
        console.warn("Execution failed:", exec.error);
        continue;
      }

      // Use a local variable and a type assertion to set the input value on typed actions
      const chosenAction = candidates.actions[decision.primaryIndex];
      if (chosenAction.kind === "type") {
        (chosenAction as any).value = decision.inputValue ?? "";
      }
      executedActions.push(chosenAction);

      const newSnapshot = exec.newSnapshot!;
      const change = detectStateChange(snapshot, newSnapshot);

      if (config.debug) {
        console.log("\n[State Change]");
        console.log(change);
      }

      if (shouldCaptureState(change)) {
        await writeStateToDataset({
          taskId,
          action: candidates.actions[decision.primaryIndex],
          snapshot: newSnapshot,
          change,
          page,
          config: {
            baseDir: config.datasetDir,
            debug: config.debug,
            saveModalCrop: true,
          },
        });
      }

      // Move to next iteration
      snapshot = newSnapshot;
    }

    console.warn("\n⚠️ MAX ITERATIONS REACHED — task not completed.");
    return {
      app,
      taskId,
      taskText,
      completed: false,
      iterations: config.maxIterations,
      reasons: ["Max iterations reached"],
    };
  } finally {
    try {
      const authDir = path.join(process.cwd(), "auth");
      const statePath = path.join(authDir, "session.json");
      const state = await context.storageState();

      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

      console.log(`[saveLoginState] Saved shared storage state to: ${statePath}`);
    } catch (err) {
      console.error("[saveLoginState] Error saving storage state:", err);
    }

    if (browser) {
      await browser.close();
    }
  }
}

// CLI launcher
if (require.main === module) {
  (async () => {
    const [appArg, startUrlArg, ...taskParts] = process.argv.slice(2);
    const app = appArg || "ExampleApp";
    const startUrl = startUrlArg || "https://example.com";
    const taskText =
      taskParts.join(" ").trim() || "Create a new project called 'Softlight Demo'";

    await runTask(app, startUrl, taskText, {
      maxIterations: 12,
      headless: false,
      debug: true,
      datasetDir: "dataset",
      model: "gpt-4.1",
    });
  })();
}
