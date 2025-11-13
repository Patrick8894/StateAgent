// src/runTask.ts

import { Browser, Page } from "playwright";
import {
  Plan,
  PlanStepContext,
  DomSnapshot,
  CandidateAction,
} from "./types";
import { generatePlanForTask } from "./planner";
import {
  createBrowserAndPage,
  getDomSnapshot,
  curateCandidateActions,
} from "./browseAndCurate";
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

/**
 * Configuration for an entire run.
 */
interface RunConfig {
  /** Max actions to try per step before giving up on that step. */
  maxActionsPerStep: number;

  /** Model name used for planner, action decision, and completion checking. */
  model: string;

  /** Headless or visible browser. */
  headless: boolean;

  /** Base dataset folder. */
  datasetDir: string;

  /** Debug logging toggle. */
  debug: boolean;
}

/**
 * Per-step run result.
 */
interface StepRunResult {
  step: PlanStepContext;
  completed: boolean;
  attempts: number;
  errors: string[];
}

/**
 * Full run report.
 */
interface TaskRunReport {
  app: string;
  taskId: string;
  taskText: string;
  steps: StepRunResult[];
}

/**
 * Derive a simple taskId from app + taskText for folder naming.
 */
function makeTaskId(app: string, taskText: string): string {
  const slug = taskText
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "_")
    .replace(/^_+|_+$/g, "");
  return `${app.toLowerCase()}_${slug || "task"}`;
}

/**
 * Small helper to log step header.
 */
function logStepHeader(step: PlanStepContext) {
  console.log(
    `\n==============================\n` +
      `Step ${step.stepId}: ${step.goal}\n` +
      `==============================`
  );
}

/**
 * Run a single PlanStepContext:
 *  - loop over actions up to maxActionsPerStep
 *  - decide action with LLM, execute, resnapshot
 *  - detect state, write dataset
 *  - check completion
 */
async function runSingleStep(
  app: string,
  taskId: string,
  planStep: PlanStepContext,
  page: Page,
  prevSnapshot: DomSnapshot | null,
  config: RunConfig
): Promise<{ result: StepRunResult; lastSnapshot: DomSnapshot | null }> {
  const stepResult: StepRunResult = {
    step: planStep,
    completed: false,
    attempts: 0,
    errors: [],
  };

  let currentSnapshot = prevSnapshot;

  // If we don't have a snapshot yet (first step), take one now
  if (!currentSnapshot) {
    currentSnapshot = await getDomSnapshot(page);
  }

  for (let attempt = 1; attempt <= config.maxActionsPerStep; attempt++) {
    stepResult.attempts = attempt;

    logStepHeader(planStep);
    console.log(`Attempt ${attempt}/${config.maxActionsPerStep}`);

    // 1) Summarize snapshot + curate candidates
    const summary = summarizeSnapshot(currentSnapshot);
    const summaryText = snapshotSummaryToText(summary);

    if (config.debug) {
      console.log("\n[Summary]");
      console.log(summaryText);
    }

    const candidates: CandidateAction[] = curateCandidateActions(
      planStep,
      currentSnapshot
    );

    if (!candidates.length) {
      const msg = "No candidate actions found; aborting this step.";
      console.warn(msg);
      stepResult.errors.push(msg);
      break;
    }

    if (config.debug) {
      console.log("\n[Candidates]");
      candidates.forEach((c, idx) => {
        if (c.kind === "click") {
          console.log(
            `  [${idx}] CLICK "${c.elementText}" (score=${c.score})`
          );
        } else if (c.kind === "type") {
          console.log(
            `  [${idx}] TYPE "${c.value}" into "${c.fieldLabel || c.elementId}" (score=${c.score})`
          );
        } else if (c.kind === "scroll") {
          console.log(
            `  [${idx}] SCROLL ${c.direction} ${c.pixels}px (score=${c.score})`
          );
        }
      });
    }

    // 2) Decide action with LLM
    const decision = await decideActionWithLLM(
      planStep,
      summary,
      candidates,
      {
        model: config.model,
        maxCandidatesInPrompt: 8,
      }
    );

    if (config.debug) {
      console.log("\n[LLM Decision]");
      console.log("Primary:", decision.primary);
      console.log("Fallback:", decision.fallback ?? "(none)");
      console.log("Explanation:", decision.explanation);
    }

    const executorConfig: ActionExecutorConfig = {
      debug: config.debug,
      postActionWaitMs: 500,
      actionTimeoutMs: 5000,
    };

    // 3) Execute primary; if it fails, try fallback once.
    const tryAction = async (
      action: CandidateAction
    ): Promise<DomSnapshot | null> => {
      const execResult = await executeActionAndResnapshot(
        page,
        action,
        executorConfig
      );
      if (!execResult.ok) {
        const errMsg = `Action failed (${action.kind}): ${
          execResult.error || "unknown error"
        }`;
        console.warn(errMsg);
        stepResult.errors.push(errMsg);
        return null;
      }
      return execResult.newSnapshot ?? null;
    };

    let newSnapshot =
      (await tryAction(decision.primary)) ?? null;

    if (!newSnapshot && decision.fallback) {
      console.log(
        "[runTask] Primary action failed, trying fallback..."
      );
      newSnapshot = await tryAction(decision.fallback);
    }

    if (!newSnapshot) {
      console.warn(
        "[runTask] Both primary and fallback actions failed; finishing step attempts."
      );
      break;
    }

    // 4) Detect state change & possibly write to dataset
    const change = detectStateChange(currentSnapshot, newSnapshot);
    if (config.debug) {
      console.log("\n[State Change]");
      console.log("isNewState:", change.isNewState);
      console.log("stateType:", change.stateType);
      console.log("reasons:", change.reasons);
    }

    if (shouldCaptureState(change)) {
      await writeStateToDataset({
        taskId,
        planStep,
        action: decision.primary,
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

    // 5) Check step completion (LLM)
    const newSummary = summarizeSnapshot(newSnapshot);
    const completionModule = await import(
      "./stepCompletionChecker"
    );
    const { checkStepCompletion } = completionModule;

    const completionResult = await checkStepCompletion(
      planStep,
      newSummary,
      { model: config.model }
    );

    console.log("\n[Step Completion]");
    console.log("Completed?", completionResult.completed);
    console.log("Reasons:", completionResult.reasons);
    if (config.debug) {
      console.log("Hard signals:", completionResult.hardSignals);
    }

    if (completionResult.completed) {
      stepResult.completed = true;
      currentSnapshot = newSnapshot;
      console.log(
        `✅ Step ${planStep.stepId} marked as completed after ${attempt} attempt(s).`
      );
      break;
    } else {
      // Not completed; continue loop with updated snapshot
      currentSnapshot = newSnapshot;
      console.log(
        `Step ${planStep.stepId} not yet completed; continuing...`
      );
    }
  }

  if (!stepResult.completed) {
    console.warn(
      `⚠️ Step ${planStep.stepId} did NOT complete within ${config.maxActionsPerStep} attempts.`
    );
  }

  return { result: stepResult, lastSnapshot: currentSnapshot };
}

/**
 * Top-level run function: plan → browser → run steps → report.
 */
export async function runTask(
  app: string,
  startUrl: string,
  taskText: string,
  cfg?: Partial<RunConfig>
): Promise<TaskRunReport> {
  const config: RunConfig = {
    maxActionsPerStep: cfg?.maxActionsPerStep ?? 6,
    model: cfg?.model ?? "gpt-4.1-mini",
    headless: cfg?.headless ?? false,
    datasetDir: cfg?.datasetDir ?? "dataset",
    debug: cfg?.debug ?? true,
  };

  console.log("==================================================");
  console.log(`App:       ${app}`);
  console.log(`Start URL: ${startUrl}`);
  console.log(`Task:      ${taskText}`);
  console.log("==================================================\n");

  // 1) Plan
  const plan: Plan = await generatePlanForTask(app, taskText, {
    model: config.model,
    maxSteps: 5,
  });

  console.log("[Planner] Generated plan:");
  plan.steps.forEach((s) => {
    console.log(
      `  ${s.stepId}: ${s.goal} (signals: ${s.successSignals.join(
        ", "
      )})`
    );
  });

  // Derive taskId
  const taskId = makeTaskId(app, taskText);

  // 2) Browser setup
  let browser: Browser | null = null;
  let page: Page | null = null;

  const stepResults: StepRunResult[] = [];
  let snapshot: DomSnapshot | null = null;

  try {
    const { browser: br, page: pg } = await createBrowserAndPage({
      startUrl,
      headless: config.headless,
      loginFn: undefined, // plug in app-specific login later
    });

    browser = br;
    page = pg;

    // Initial snapshot
    snapshot = await getDomSnapshot(page);

    // 3) Run each step
    for (const step of plan.steps) {
      const { result, lastSnapshot } = await runSingleStep(
        app,
        taskId,
        step,
        page,
        snapshot,
        config
      );

      stepResults.push(result);
      snapshot = lastSnapshot;

      // If a step completely fails, you can choose to abort entire task here.
      // For now, we keep going to see how far we get.
    }
  } finally {
    if (browser) {
      await browser.close();
    }
  }

  const report: TaskRunReport = {
    app,
    taskId,
    taskText,
    steps: stepResults,
  };

  console.log("\n==================================================");
  console.log("Task run report:");
  console.log(JSON.stringify(report, null, 2));
  console.log("==================================================");

  return report;
}

/**
 * CLI entrypoint:
 *
 * Usage:
 *   npx ts-node src/runTask.ts "Linear" "https://linear.app/..." "Create a new project called 'Softlight Demo'"
 *
 * If arguments are omitted, we use simple defaults for quick testing.
 */
if (require.main === module) {
  (async () => {
    const [appArg, startUrlArg, ...taskParts] = process.argv.slice(2);
    const app = appArg || "ExampleApp";
    const startUrl = startUrlArg || "https://example.com";
    const taskText =
      taskParts.join(" ").trim() ||
      "Create a new project called 'Softlight Demo'";

    try {
      await runTask(app, startUrl, taskText, {
        headless: false,
        debug: true,
        datasetDir: "dataset",
        maxActionsPerStep: 6,
      });
    } catch (err) {
      console.error("Error running task:", err);
      process.exit(1);
    }
  })();
}
