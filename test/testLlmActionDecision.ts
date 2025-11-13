// src/testLlmActionDecision.ts

import { decideActionWithLLM } from "../src/llmActionDecision";
import { PlanStepContext, SnapshotSummary, CandidateAction } from "../src/types";


async function main() {
  // 1) Fake planner step
  const step: PlanStepContext = {
    stepId: "s2",
    goal: "Open the create project UI",
    successSignals: ["Create project", "New project", "Project name field"],
    affordances: [
      "Button labeled 'Create project'",
      "Plus button near project list",
    ],
    // no formValues for this step
  };

  // 2) Fake snapshot summary (pretend we’re on a Projects page with a button)
  const snapshotSummary: SnapshotSummary = {
    url: "https://example.com/projects",
    headings: ["Projects", "Active projects"],
    hasModal: false,
    dialogs: [],
    primaryButtons: ["Create project", "Import projects"],
    otherClickables: ["Settings", "Help", "Search"],
    inputs: [
      {
        id: "i0",
        label: "Search",
        placeholder: "Search projects…",
        type: "text",
      },
    ],
  };

  // 3) Fake candidates (what browseAndCurate would have produced)
  const candidates: CandidateAction[] = [
    {
      kind: "click",
      elementId: "c0",
      score: 12,
      reason: `Clickable "Create project" matched goal`,
      elementText: "Create project",
    },
    {
      kind: "click",
      elementId: "c1",
      score: 5,
      reason: `Clickable "Import projects" somewhat related`,
      elementText: "Import projects",
    },
    {
      kind: "scroll",
      direction: "down",
      pixels: 700,
      score: 1,
      reason: "Fallback scroll if nothing else works",
    },
  ];

  console.log("=== Test: decideActionWithLLM ===");
  console.log("Step goal:", step.goal);
  console.log("Snapshot URL:", snapshotSummary.url);
  console.log("Primary buttons:", snapshotSummary.primaryButtons);
  console.log("Candidates:");
  candidates.forEach((c, idx) => {
    if (c.kind === "click") {
      console.log(
        `  [${idx}] CLICK "${c.elementText}" (score=${c.score}, reason=${c.reason})`
      );
    } else if (c.kind === "scroll") {
      console.log(
        `  [${idx}] SCROLL ${c.direction} ${c.pixels}px (score=${c.score}, reason=${c.reason})`
      );
    } else if (c.kind === "type") {
      console.log(
        `  [${idx}] TYPE "${c.value}" into "${c.fieldLabel || c.elementId}" (score=${c.score}, reason=${c.reason})`
      );
    }
  });

  console.log("\nCalling decideActionWithLLM...\n");

  try {
    const decision = await decideActionWithLLM(
      step,
      snapshotSummary,
      candidates,
      {
        model: "gpt-4.1-mini",
        maxCandidatesInPrompt: 8,
      }
    );

    console.log("=== LLM Decision ===");
    console.log("Primary action:", decision.primary);
    console.log("Fallback action:", decision.fallback ?? "(none)");
    console.log("\nLLM explanation:\n", decision.explanation);
  } catch (err) {
    console.error("Error while deciding action:", err);
    process.exit(1);
  }
}

main();
