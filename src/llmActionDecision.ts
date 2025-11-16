import OpenAI from "openai";
import {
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
  index: number; // index into the sorted+truncated candidates array
  description: string;
}

/**
 * Build the system prompt describing the model's role and output schema.
 */
function buildSystemPrompt(): string {
  return `
You are an action-selection module in a web UI agent.

Your job:
- You receive a high-level TASK GOAL and a compact summary of the current page,
  plus a small list of candidate actions.
- Each candidate action is already executable and safe.
- You must choose the SINGLE best action to move toward the task goal.
- You may also choose ONE optional fallback action, in case the primary fails.

Task goal:
- A natural-language description of what the user ultimately wants to achieve.

Snapshot summary:
- A compact description of the current page (URL, headings, dialogs, inputs, etc.).
- Clickable elements (buttons/links) are described mainly via the candidates.

Candidates:
- Each candidate has:
  - index: integer index into the provided candidates list (0-based)
  - description: human-friendly description, including element text/label if present.

You MUST return a JSON object with this exact shape:

{
  "primaryIndex": number,         // required, 0-based index into the provided candidates
  "fallbackIndex": number | null, // optional, may be null
  "explanation": string           // short explanation of why you chose these actions
}

Rules:
- primaryIndex MUST be a valid index from the given candidates.
- fallbackIndex must be either null or another valid index (different from primaryIndex).
- Use the page summary (headings, dialogs, inputs) to understand context and disambiguate.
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
): { modelCandidates: ModelCandidate[]; topCandidates: CandidateAction[] } {
  const sorted = [...candidates].sort((a, b) => b.score - a.score);
  const topCandidates = sorted.slice(0, max);

  const modelCandidates: ModelCandidate[] = topCandidates.map((c, idx) => {
    let description = "";
    if (c.kind === "click") {
      description = `CLICK: "${c.elementText || "unknown element"}" (score=${c.score})`;
    } else if (c.kind === "type") {
      description = `TYPE: value="${c.value}" into field "${c.fieldLabel || c.elementId}" (score=${c.score})`;
    } else if (c.kind === "scroll") {
      description = `SCROLL: ${c.direction} by ${c.pixels}px (score=${c.score})`;
    }

    return {
      index: idx, // index into topCandidates
      description,
    };
  });

  return { modelCandidates, topCandidates };
}

/**
 * Apply the model's index choice back onto the original CandidateAction array.
 * We sorted/truncated candidates before sending them, so we must map back.
 */
function mapModelIndexToCandidate(
  sortedTruncated: CandidateAction[],
  modelIndex: number | null | undefined
): CandidateAction | undefined {
  if (modelIndex === null || modelIndex === undefined) return undefined;
  if (modelIndex < 0 || modelIndex >= sortedTruncated.length) return undefined;
  return sortedTruncated[modelIndex];
}

/**
 * Main function: use an LLM to choose the best candidate action.
 *
 * Inputs:
 *  - taskGoal: the global natural-language task the agent is trying to solve
 *  - snapshotSummary: compact summary of the page
 *  - candidates: curated candidate actions (deterministic)
 *
 * Output:
 *  - { primary, fallback, explanation }
 */
export async function decideActionWithLLM(
  taskGoal: string,
  snapshotSummary: SnapshotSummary,
  candidates: CandidateAction[],
  config: LlmActionDecisionConfig = {}
): Promise<ChosenAction> {
  if (!candidates.length) {
    throw new Error("decideActionWithLLM: no candidates provided");
  }

  const model = config.model ?? "gpt-4.1";
  const maxCandidatesInPrompt = config.maxCandidatesInPrompt ?? 100;

  // 2) Sort & truncate candidates by score; prepare model-facing descriptions
  const { modelCandidates, topCandidates } = buildModelCandidates(
    candidates,
    maxCandidatesInPrompt
  );

  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });

  const systemPrompt = buildSystemPrompt();

  const userPayload = {
    taskGoal,
    snapshotSummary: {
      url: snapshotSummary.url,
      headings: snapshotSummary.headings,
      hasModal: snapshotSummary.hasModal,
      dialogs: snapshotSummary.dialogs,
      inputs: snapshotSummary.inputs,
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
          "Select the best primary and optional fallback action for the given TASK GOAL.\n" +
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
  let primary = mapModelIndexToCandidate(topCandidates, primaryIndex);
  let fallback =
    fallbackIndex !== null
      ? mapModelIndexToCandidate(topCandidates, fallbackIndex)
      : undefined;

  // If model gave an invalid primary index, fall back to deterministic best
  if (!primary) {
    primary = topCandidates[0];
  }

  // Ensure fallback is different from primary; if not, drop it
  if (fallback && fallback === primary) {
    fallback = undefined;
  }

  return {
    primary,
    fallback,
    explanation,
  };
}

/**
 * Optional: small CLI/debug runner to test this module in isolation.
 */
if (require.main === module) {
  (async () => {
    console.log(
      "llmActionDecision.ts is intended to be used by the agent loop.\n" +
        "Add a dedicated test file if you want to debug it in isolation."
    );
  })();
}
