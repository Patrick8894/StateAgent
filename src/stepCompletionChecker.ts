// src/stepCompletionChecker.ts

import OpenAI from "openai";
import { PlanStepContext, SnapshotSummary } from "./types";
import { snapshotSummaryToText } from "./snapshotSummary";
import "dotenv/config";

/**
 * Configuration for the step completion checker.
 */
export interface StepCompletionCheckerConfig {
  /** OpenAI model name to use, e.g. "gpt-4.1-mini". */
  model?: string;
}

/**
 * Result returned by the step completion checker.
 */
export interface StepCompletionResult {
  /** Whether the current snapshot satisfies the step's goal. */
  completed: boolean;
  /** Short natural-language reasons explaining the decision. */
  reasons: string[];
  /**
   * Deterministic signals we computed before calling the LLM
   * (useful for debugging and for prompts).
   */
  hardSignals: string[];
}

/**
 * Compute “hard” deterministic signals from the snapshot and step.
 * These are fed both to the LLM and returned to the caller.
 */
function computeHardSignals(
  step: PlanStepContext,
  snapshot: SnapshotSummary
): string[] {
  const signals: string[] = [];

  const successSignals = step.successSignals ?? [];

  const textBlobs: string[] = [];

  // Gather text surfaces from the snapshot
  textBlobs.push(...snapshot.headings);
  textBlobs.push(...snapshot.primaryButtons);
  textBlobs.push(...snapshot.otherClickables);
  for (const dlg of snapshot.dialogs) {
    if (dlg.title) textBlobs.push(dlg.title);
    if (dlg.textSnippet) textBlobs.push(dlg.textSnippet);
  }

  const lowerBlobs = textBlobs.map((t) => t.toLowerCase());

  // 1) Success signal matches
  for (const sig of successSignals) {
    const sigLower = sig.toLowerCase();
    if (!sigLower.trim()) continue;

    const found = lowerBlobs.some((blob) => blob.includes(sigLower));
    if (found) {
      signals.push(`Found success signal "${sig}" in page text.`);
    }
  }

  // 2) Modal presence if affordances mention dialogs/modals
  const affordancesLower = step.affordances.map((a) => a.toLowerCase());
  const wantsDialog =
    affordancesLower.some((a) => a.includes("dialog")) ||
    affordancesLower.some((a) => a.includes("modal"));
  if (wantsDialog && snapshot.hasModal) {
    signals.push("Modal/dialog is visible and step affordances mention dialog/modal.");
  }

  // 3) Inputs presence for form-filling steps
  if (step.formValues && Object.keys(step.formValues).length > 0) {
    const expectedFields = Object.keys(step.formValues);
    const inputLabels = snapshot.inputs
      .map((i) => i.label || i.placeholder || "")
      .filter(Boolean)
      .map((t) => t.toLowerCase());

    for (const field of expectedFields) {
      const fieldLower = field.toLowerCase();
      const found = inputLabels.some((lbl) => lbl.includes(fieldLower));
      if (found) {
        signals.push(
          `Input field related to "${field}" is present (based on label/placeholder).`
        );
      }
    }
  }

  // 4) URL contains hints (very light heuristic)
  const goalLower = step.goal.toLowerCase();
  const urlLower = snapshot.url.toLowerCase();
  if (goalLower.includes("settings") && urlLower.includes("settings")) {
    signals.push('URL contains "settings" and goal mentions settings.');
  }
  if (goalLower.includes("project") && urlLower.includes("project")) {
    signals.push('URL contains "project" and goal mentions project.');
  }

  return signals;
}

/**
 * Build the system prompt for the LLM, describing its role + output format.
 */
function buildSystemPrompt(): string {
  return `
You are a step-completion checker in a web UI agent.

Your job:
- You receive a high-level goal for the current step,
  a compact summary of the current page,
  and a set of deterministic "hard signals".
- You must decide whether the current step's goal is satisfied.

You MUST return a JSON object with this exact shape:

{
  "completed": boolean,
  "reasons": string[]
}

Rules:
- "completed" is true ONLY if the current page clearly satisfies the goal.
- Use "successSignals" from the step and UI text to infer completion.
- Use the "hardSignals" as strong evidence but still apply common sense.
- If the information is ambiguous, set "completed": false.
- "reasons" MUST be a short list (1-3 items) of human-readable strings.
- Do NOT include any extra top-level fields.
- Do NOT output comments or text outside the JSON object.
`;
}

/**
 * Main function:
 * Decide whether the step is completed in the current snapshot.
 *
 * Inputs:
 *  - step: planner step (goal + success signals + affordances + optional formValues)
 *  - snapshotSummary: summary of the current page state
 *
 * Output:
 *  - { completed, reasons, hardSignals }
 */
export async function checkStepCompletion(
  step: PlanStepContext,
  snapshotSummary: SnapshotSummary,
  config: StepCompletionCheckerConfig = {}
): Promise<StepCompletionResult> {
  const model = config.model ?? "gpt-4.1-mini";
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });

  // 1) Compute deterministic signals
  const hardSignals = computeHardSignals(step, snapshotSummary);

  // 2) Build snapshot text (for model context)
  const snapshotText = snapshotSummaryToText(snapshotSummary);

  // 3) Prepare LLM payload
  const systemPrompt = buildSystemPrompt();

  const userPayload = {
    step: {
      stepId: step.stepId,
      goal: step.goal,
      successSignals: step.successSignals,
      affordances: step.affordances,
      formValues: step.formValues ?? {},
    },
    snapshotSummary: {
      url: snapshotSummary.url,
      headings: snapshotSummary.headings,
      hasModal: snapshotSummary.hasModal,
      dialogs: snapshotSummary.dialogs,
      primaryButtons: snapshotSummary.primaryButtons,
      otherClickables: snapshotSummary.otherClickables,
      inputs: snapshotSummary.inputs,
      textualDescription: snapshotText,
    },
    hardSignals,
  };

  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content:
          "Decide whether the step is completed given this JSON context:\n\n" +
          JSON.stringify(userPayload, null, 2),
      },
    ],
    response_format: { type: "json_object" },
    temperature: 0.1,
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) {
    // If the model fails, be safe and say "not completed"
    return {
      completed: false,
      reasons: ["Model returned empty content; treating as incomplete."],
      hardSignals,
    };
  }

  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    return {
      completed: false,
      reasons: [
        "Failed to parse JSON from model response; treating as incomplete.",
      ],
      hardSignals,
    };
  }

  const completed =
    typeof parsed.completed === "boolean" ? parsed.completed : false;

  const reasons: string[] = Array.isArray(parsed.reasons)
    ? parsed.reasons
        .filter((r: any) => typeof r === "string")
        .map((r: string) => r.trim())
        .filter((r: string) => r.length > 0)
    : ["No valid reasons returned by model."];

  return {
    completed,
    reasons,
    hardSignals,
  };
}

/**
 * Optional CLI placeholder.
 * You can add a tiny harness here if you want to test manually.
 */
if (require.main === module) {
  console.log(
    "stepCompletionChecker.ts is intended to be called from the main control loop.\n" +
      "Create a separate test script (e.g. testStepCompletionChecker.ts) to feed it fake data."
  );
}
