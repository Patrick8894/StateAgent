import OpenAI from "openai";
import {
  SnapshotSummary,
  CandidateAction,
} from "./types";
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
 * - primaryIndex: index into the original candidates array (0-based)
 * - fallbackIndex: optional second-best index (0-based) or null
 * - explanation: short natural-language reasoning from the model
 */
export interface ChosenAction {
  primaryIndex: number;
  fallbackIndex?: number | null;
  inputValue?: string | null;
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

Inputs note:
- Some inputs may be rich contenteditable fields or standard inputs (textareas, inputs, selects).
- An input candidate can also represent a boolean control such as a checkbox.
- To indicate toggling a checkbox, include the single character "X" (capital X) as inputValue in your JSON response. Treat "X" as the toggle command for checkbox-like inputs.

Executed actions:
- You are also provided with a list of past executed actions (executedActions).
- Each entry describes a previously attempted action and its result (success/failure and any short notes).
- Use this history to avoid repeating actions that already failed, to prefer actions that are complementary, and to reason about what should be tried next.
- If a previously attempted action indicates a transient failure, you may still choose it as primary but explain why retrying is reasonable.
- Noted that the value in a TYPE action in executedActions is the text that was typed (or "X" if it was a checkbox toggle).

You MUST return a JSON object with this exact shape:

{
  "primaryIndex": number,         // required, 0-based index into the provided candidates
  "fallbackIndex": number | null, // optional, may be null
  "inputValue": string | null,    // If the selected primary action is a TYPE candidate, you MUST include this string with the text to type (or "X" to toggle a checkbox). Otherwise it may be null.
  "explanation": string           // short explanation of why you chose these actions
}

Rules:
- primaryIndex MUST be a valid index from the given candidates.
- fallbackIndex must be either null or another valid index (different from primaryIndex).
- If the candidate at primaryIndex is a TYPE candidate, you MUST include a non-null string in inputValue with the text to type (or "X" for checkbox toggle).
- If the candidate at primaryIndex is NOT a TYPE candidate, inputValue should be null.
- Use the page summary (headings, dialogs, inputs) and the executedActions history to understand context and disambiguate.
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
): {
  modelCandidates: ModelCandidate[];
  topCandidates: CandidateAction[];
  topCandidateOrigIndices: number[];
} {
  const topCandidates = candidates.slice(0, max);
  const topCandidateOrigIndices = topCandidates.map((_, i) => i);

  const modelCandidates: ModelCandidate[] = topCandidates.map((c, idx) => {
    let description = "";
    if (c.kind === "click") {
      description = `CLICK: "${c.elementText || "unknown element"}"`;
    } else if (c.kind === "type") {
      description = `TYPE: value="${c.value}" into field with fieldLabel="${c.fieldLabel || "unknown"}" or ariaLabel="${c.ariaLabel || "unknown"}"`;
    } else if (c.kind === "scroll") {
      description = `SCROLL: ${c.direction} by ${c.pixels}px`;
    }

    return {
      index: idx, // index into topCandidates
      description,
    };
  });

  return { modelCandidates, topCandidates, topCandidateOrigIndices };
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
  executedActions: CandidateAction[],
  config: LlmActionDecisionConfig = {}
): Promise<ChosenAction> {
  if (!candidates.length) {
    throw new Error("decideActionWithLLM: no candidates provided");
  }

  const model = config.model ?? "gpt-4.1";
  const maxCandidatesInPrompt = config.maxCandidatesInPrompt ?? 100;

  const {
    modelCandidates,
    topCandidates,
    topCandidateOrigIndices,
  } = buildModelCandidates(candidates, maxCandidatesInPrompt);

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
    executedActions: executedActions,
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

  // modelIndex refers to index into the truncated topCandidates array (0-based)
  let primaryModelIndex: number | null =
    typeof parsed.primaryIndex === "number" ? parsed.primaryIndex : null;
  let fallbackModelIndex: number | null =
    typeof parsed.fallbackIndex === "number" ? parsed.fallbackIndex : null;
  let inputValue: string | null =
    typeof parsed.inputValue === "string" ? parsed.inputValue : null;

  const explanation: string =
    typeof parsed.explanation === "string"
      ? parsed.explanation
      : "No explanation provided by model.";

  // Boundary checks: ensure model indices are within topCandidates range
  const topCount = topCandidates.length;
  if (topCount === 0) {
    throw new Error("decideActionWithLLM: no top candidates available");
  }

  if (
    primaryModelIndex === null ||
    primaryModelIndex === undefined ||
    primaryModelIndex < 0 ||
    primaryModelIndex >= topCount
  ) {
    // fallback to deterministic first candidate in topCandidates
    primaryModelIndex = 0;
  }

  if (
    fallbackModelIndex !== null &&
    (fallbackModelIndex < 0 || fallbackModelIndex >= topCount)
  ) {
    // invalid fallback → drop it
    fallbackModelIndex = null;
  }

  // Ensure fallback different from primary
  if (fallbackModelIndex !== null && fallbackModelIndex === primaryModelIndex) {
    fallbackModelIndex = null;
  }

  // Map model indices back to original candidates' indices
  const primaryIndex = topCandidateOrigIndices[primaryModelIndex];
  const fallbackIndex =
    fallbackModelIndex !== null ? topCandidateOrigIndices[fallbackModelIndex] : null;

  

  return {
    primaryIndex,
    fallbackIndex,
    inputValue,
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
