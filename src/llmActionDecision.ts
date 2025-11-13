// src/llmActionDecision.ts

import OpenAI from "openai";
import {
  PlanStepContext,
  SnapshotSummary,
  CandidateAction,
} from "./types";
import { snapshotSummaryToText } from "./snapshotSummary";
import "dotenv/config";

/**
 * Configuration for the LLM-based action decision module.
 */
export interface LlmActionDecisionConfig {
  /** OpenAI model name (e.g. "gpt-4.1-mini") */
  model?: string;

  /**
   * Maximum number of candidate actions to show to the model.
   * If there are more, we keep the highest-scoring ones.
   */
  maxCandidatesInPrompt?: number;
}

/**
 * Output structure from the decision module:
 * - primary: the action we will execute
 * - fallback: optional second-best choice
 * - explanation: short natural-language reasoning from the model
 */
export interface ChosenAction {
  primary: CandidateAction;
  fallback?: CandidateAction;
  explanation: string;
}

/**
 * Internal shape of how we present candidates to the LLM.
 * Keep it simple and model-friendly (no DOM ids or low-level details).
 */
interface ModelCandidate {
  index: number; // index into the original candidates array
  kind: CandidateAction["kind"];
  score: number;
  description: string;
}

/**
 * Build the system prompt describing the model's role and output schema.
 */
function buildSystemPrompt(): string {
  return `
You are an action-selection module in a web UI agent.

Your job:
- You receive a high-level goal for the current step, a summary of the current page,
  and a small list of candidate actions.
- Each candidate action is already executable and safe.
- You must choose the SINGLE best action to move toward the goal.
- You may also choose ONE optional fallback action, in case the primary fails.

Types:

Step context:
- step.goal: human-readable description of the step.
- step.successSignals: short phrases that indicate the step is completed.
- step.affordances: hints about likely useful UI elements.

Snapshot summary:
- A compact description of the current page (headings, buttons, inputs, etc.).

Candidates:
- Each candidate has:
  - index: integer index into the provided candidates list (0-based)
  - kind: "click" | "type" | "scroll"
  - score: numeric relevance score (higher is better)
  - description: human-friendly description, including element text/label if present.

You MUST return a JSON object with this exact shape:

{
  "primaryIndex": number,        // required, 0-based index into the provided candidates
  "fallbackIndex": number | null, // optional, may be null
  "explanation": string          // short explanation of why you chose these actions
}

Rules:
- primaryIndex MUST be a valid index from the given candidates.
- fallbackIndex must be either null or another valid index (different from primaryIndex).
- Prefer candidates with higher score that better match the goal and success signals.
- Avoid obviously destructive or unrelated actions.
- Do NOT include any extra top-level fields.
- Do NOT output comments or text outside the JSON object.
`;
}

/**
 * Prepare the candidate list in a model-friendly form, with indexes.
 */
function buildModelCandidates(
  candidates: CandidateAction[],
  max: number
): ModelCandidate[] {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const truncated = sorted.slice(0, max);

  const modelCands: ModelCandidate[] = truncated.map((c, idx) => {
    let description = "";
    if (c.kind === "click") {
      description = `CLICK: "${c.elementText || "unknown element"}"`;
    } else if (c.kind === "type") {
      description = `TYPE: value="${c.value}" into field "${c.fieldLabel || c.elementId}"`;
    } else if (c.kind === "scroll") {
      description = `SCROLL: ${c.direction} by ${c.pixels}px`;
    }

    return {
      index: idx, // note: this is index into truncated list, not original
      kind: c.kind,
      score: c.score,
      description: `${description} (score=${c.score}, reason=${c.reason})`,
    };
  });

  return modelCands;
}

/**
 * Apply the model's index choice back onto the original CandidateAction array.
 * We sorted/truncated candidates before sending them, so we must map back.
 */
function mapModelIndexToCandidate(
  originalCandidates: CandidateAction[],
  sortedTruncated: CandidateAction[],
  modelIndex: number | null | undefined
): CandidateAction | undefined {
  if (modelIndex === null || modelIndex === undefined) return undefined;
  if (modelIndex < 0 || modelIndex >= sortedTruncated.length) return undefined;
  const chosen = sortedTruncated[modelIndex];

  // `sortedTruncated` elements are references to objects from originalCandidates,
  // so we can just return `chosen`.
  return chosen;
}

/**
 * Main function: use an LLM to choose the best candidate action.
 *
 * Inputs:
 *  - step: the current planner step (goal + success signals + affordances)
 *  - snapshotSummary: compact summary of the page
 *  - candidates: curated candidate actions (deterministic)
 *
 * Output:
 *  - { primary, fallback, explanation }
 */
export async function decideActionWithLLM(
  step: PlanStepContext,
  snapshotSummary: SnapshotSummary,
  candidates: CandidateAction[],
  config: LlmActionDecisionConfig = {}
): Promise<ChosenAction> {
  if (!candidates.length) {
    throw new Error("decideActionWithLLM: no candidates provided");
  }

  const model = config.model ?? "gpt-4.1-mini";
  const maxCandidatesInPrompt = config.maxCandidatesInPrompt ?? 8;

  // Build a human-readable summary of the page
  const snapshotText = snapshotSummaryToText(snapshotSummary);

  // Sort & truncate candidates by score, but keep a copy so we map correctly
  const sortedByScore = [...candidates].sort((a, b) => b.score - a.score);
  const topCandidates = sortedByScore.slice(0, maxCandidatesInPrompt);

  const modelCandidates = buildModelCandidates(
    topCandidates,
    maxCandidatesInPrompt
  );

  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });

  const systemPrompt = buildSystemPrompt();

  const userPayload = {
    step: {
      stepId: step.stepId,
      goal: step.goal,
      successSignals: step.successSignals,
      affordances: step.affordances,
    },
    snapshotSummary: {
      url: snapshotSummary.url,
      headings: snapshotSummary.headings,
      hasModal: snapshotSummary.hasModal,
      dialogs: snapshotSummary.dialogs,
      primaryButtons: snapshotSummary.primaryButtons,
      otherClickables: snapshotSummary.otherClickables,
      inputs: snapshotSummary.inputs,
      // Also include the textual representation for convenience
      textualDescription: snapshotText,
    },
    candidates: modelCandidates,
  };

  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: systemPrompt },
      {
        role: "user",
        content:
          "Select the best primary and optional fallback action for the given step.\n" +
          "Here is the context JSON:\n\n" +
          JSON.stringify(userPayload, null, 2),
      },
    ],
    response_format: { type: "json_object" },
    temperature: 0.1,
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) {
    throw new Error("decideActionWithLLM: model returned empty content");
  }

  let parsed: any;
  try {
    parsed = JSON.parse(content);
  } catch (err) {
    throw new Error(
      `decideActionWithLLM: failed to parse JSON from model output. Raw content:\n${content}`
    );
  }

  const primaryIndex: number = parsed.primaryIndex;
  const fallbackIndex: number | null =
    parsed.fallbackIndex === null || parsed.fallbackIndex === undefined
      ? null
      : parsed.fallbackIndex;
  const explanation: string =
    typeof parsed.explanation === "string"
      ? parsed.explanation
      : "No explanation provided by model.";

  // Map back to actual CandidateAction objects
  let primary = mapModelIndexToCandidate(
    candidates,
    topCandidates,
    primaryIndex
  );
  let fallback =
    fallbackIndex !== null
      ? mapModelIndexToCandidate(candidates, topCandidates, fallbackIndex)
      : undefined;

  // If model gave an invalid primary index, fall back to deterministic best
  if (!primary) {
    primary = topCandidates[0];
  }

  // Ensure fallback is different from primary; if not, drop it
  if (fallback && fallback === primary) {
    fallback = undefined;
  }

  // As an extra safeguard, if primary is missing for some reason, pick highest score
  if (!primary) {
    primary = sortedByScore[0];
  }

  return {
    primary,
    fallback,
    explanation,
  };
}

/**
 * Optional: small CLI/debug runner to test this module in isolation.
 * Assumes you will provide a fake snapshotSummary + candidates in code.
 */
if (require.main === module) {
  (async () => {
    console.log(
      "This file is meant to be used by other modules (runTask, etc.).\n" +
        "For now, add a simple test harness here if you want to debug locally."
    );
  })();
}
