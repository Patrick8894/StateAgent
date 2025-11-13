// src/planner.ts
import OpenAI from "openai";
import { Plan, PlanStepContext } from "./types";
import "dotenv/config";

/**
 * Configuration for planner behavior.
 */
export interface PlannerConfig {
  /**
   * OpenAI model to use. You can tweak this later (e.g. "gpt-4.1-mini").
   */
  model?: string;

  /**
   * Maximum number of steps to generate.
   * The prompt also instructs the model to respect this.
   */
  maxSteps?: number;
}

/**
 * Utility: build the system message that defines the schema and behavior.
 */
function buildSystemPrompt(config: PlannerConfig): string {
  const maxSteps = config.maxSteps ?? 5;

  return `
You are a planning module in an AI agent that controls web UIs.

Your job:
- Take a natural language task and the name of a web app.
- Break the task into a small sequence of 2-${maxSteps} abstract UI steps.
- Each step describes a concrete user goal (not implementation details).
- The steps must be achievable by clicking, typing, scrolling, or selecting UI elements.

You MUST return a JSON object with this exact TypeScript-like shape:

{
  "app": string,
  "taskText": string,
  "steps": Array<{
    "stepId": string,             // like "s1", "s2", "s3"
    "goal": string,               // human-readable description of the step
    "successSignals": string[],   // text/phrases that indicate the step succeeded
    "affordances": string[],      // likely UI elements / controls used in this step
    "formValues"?: { [key: string]: string } // optional fields to fill in this step
  }>
}

Rules:
- stepId MUST be unique within the plan and follow "s1", "s2", ...
- steps MUST be ordered and represent a realistic user workflow.
- successSignals MUST be short phrases appearing in the UI when the step is done.
- affordances MUST mention generic UI controls, NOT DOM selectors.
- Use formValues only when the task clearly implies values to type (like names).
- Do NOT include any extra top-level fields outside of { app, taskText, steps }.
- Do NOT include comments or explanations outside the JSON.
- The JSON MUST be valid and parseable.
`;
}

/**
 * Utility: few-shot example for in-context learning.
 * This helps the model see what we want the plan to look like.
 */
function buildExampleUserMessage(): { role: "user"; content: string } {
  const example = {
    app: "Linear",
    taskText: "Create a new project called 'Softlight Demo'",
  };

  // Example JSON shown *inside* the message as guidance.
  const exampleJson = {
    app: "Linear",
    taskText: "Create a new project called 'Softlight Demo'",
    steps: [
      {
        stepId: "s1",
        goal: "Navigate to the Projects area or project list in Linear.",
        successSignals: ["Projects", "Project list", "Create project"],
        affordances: [
          "Sidebar item labeled 'Projects'",
          "Top navigation link labeled 'Projects'",
          "Project icon or menu entry in the sidebar",
        ],
      },
      {
        stepId: "s2",
        goal: "Open the Create Project UI (modal or page).",
        successSignals: ["Create project", "New project", "Project name field"],
        affordances: [
          "Button labeled 'Create project'",
          "Button or icon labeled 'New'",
          "Plus (+) button near the project list header",
        ],
      },
      {
        stepId: "s3",
        goal: "Fill in the project details.",
        successSignals: ["Name field filled", "Description field filled"],
        affordances: ["Text input labeled 'Name'", "Text area labeled 'Description'"],
        formValues: {
          Name: "Softlight Demo",
        },
      },
      {
        stepId: "s4",
        goal: "Submit the project creation and confirm it was created.",
        successSignals: ["Project created", "Softlight Demo", "appears in project list"],
        affordances: [
          "Button labeled 'Create' or 'Save'",
          "Success toast notification after submit",
          "New project entry in the project list",
        ],
      },
    ],
  };

  return {
    role: "user",
    content:
      `Here is an EXAMPLE of the desired input and output format.\n\n` +
      `INPUT:\n` +
      JSON.stringify(example, null, 2) +
      `\n\nOUTPUT (example only, do not repeat this plan for other tasks):\n` +
      JSON.stringify(exampleJson, null, 2),
  };
}

/**
 * Utility: runtime validation / normalization to be somewhat robust to model errors.
 */
function validateAndNormalizePlan(raw: any): Plan {
  if (typeof raw !== "object" || raw === null) {
    throw new Error("Planner output is not an object");
  }

  if (typeof raw.app !== "string") {
    throw new Error("Planner output missing 'app' string");
  }

  if (typeof raw.taskText !== "string") {
    throw new Error("Planner output missing 'taskText' string");
  }

  if (!Array.isArray(raw.steps)) {
    throw new Error("Planner output missing 'steps' array");
  }

  const steps: PlanStepContext[] = raw.steps.map((s: any, idx: number) => {
    const stepId =
      typeof s.stepId === "string" && s.stepId.trim().length > 0
        ? s.stepId
        : `s${idx + 1}`;

    const goal =
      typeof s.goal === "string" && s.goal.trim().length > 0
        ? s.goal.trim()
        : `Step ${idx + 1} for task: ${raw.taskText}`;

    const successSignals = Array.isArray(s.successSignals)
      ? s.successSignals
          .filter((x: any) => typeof x === "string")
          .map((x: string) => x.trim())
          .filter((x: string) => x.length > 0)
      : [];

    const affordances = Array.isArray(s.affordances)
      ? s.affordances
          .filter((x: any) => typeof x === "string")
          .map((x: string) => x.trim())
          .filter((x: string) => x.length > 0)
      : [];

    const formValues: Record<string, string> | undefined =
      s.formValues && typeof s.formValues === "object"
        ? Object.fromEntries(
            Object.entries(s.formValues)
              .filter(
                ([k, v]) =>
                  typeof k === "string" &&
                  typeof v === "string" &&
                  k.trim().length > 0 &&
                  v.trim().length > 0
              )
              .map(([k, v]) => [k.trim(), (v as string).trim()])
          )
        : undefined;

    return {
      stepId,
      goal,
      successSignals,
      affordances,
      ...(formValues && Object.keys(formValues).length > 0
        ? { formValues }
        : {}),
    };
  });

  return {
    app: raw.app,
    taskText: raw.taskText,
    steps,
  };
}

/**
 * Main planner function.
 *
 * Usage:
 *   const plan = await generatePlanForTask("Linear", "Create a new project called 'Softlight Demo'");
 */
export async function generatePlanForTask(
  app: string,
  taskText: string,
  config: PlannerConfig = {}
): Promise<Plan> {
  const model = config.model ?? "gpt-4.1-mini"; // adjust to your available model
  const client = new OpenAI({
    apiKey: process.env.OPENAI_API_KEY,
  });

  const system = buildSystemPrompt(config);
  const exampleMessage = buildExampleUserMessage();

  const userMessage = {
    role: "user" as const,
    content:
      `Now generate a plan for the following input, using the same JSON shape as the example (but with different content):\n\n` +
      JSON.stringify(
        {
          app,
          taskText,
        },
        null,
        2
      ),
  };

  const completion = await client.chat.completions.create({
    model,
    messages: [
      { role: "system", content: system },
      exampleMessage,
      userMessage,
    ],
    response_format: { type: "json_object" },
    temperature: 0.2,
  });

  const content = completion.choices[0]?.message?.content;
  if (!content) {
    throw new Error("Planner: model returned empty content");
  }

  let raw: any;
  try {
    raw = JSON.parse(content);
  } catch (err) {
    throw new Error(
      `Planner: failed to parse JSON from model output. Raw content:\n${content}`
    );
  }

  const plan = validateAndNormalizePlan(raw);
  return plan;
}

/**
 * Optional convenience: small CLI runner for manual testing.
 */
if (require.main === module) {
  (async () => {
    const [appArg, ...taskParts] = process.argv.slice(2);
    const appName = appArg || "Linear";
    const taskText =
      taskParts.join(" ").trim() ||
      "Create a new project called 'Softlight Demo'";

    console.log(`Generating plan for app="${appName}" task="${taskText}"...\n`);

    try {
      const plan = await generatePlanForTask(appName, taskText, {
        maxSteps: 5,
      });
      console.log(JSON.stringify(plan, null, 2));
    } catch (err) {
      console.error("Error generating plan:", err);
      process.exit(1);
    }
  })();
}
