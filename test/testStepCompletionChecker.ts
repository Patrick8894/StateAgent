// src/testStepCompletionChecker.ts

import { PlanStepContext, SnapshotSummary } from "../src/types";
import { checkStepCompletion } from "../src/stepCompletionChecker";

async function main() {
  // 1) Fake planner step: verify that a project has been created
  const step: PlanStepContext = {
    stepId: "s4",
    goal: "Confirm that the project 'Softlight Demo' was created successfully.",
    successSignals: [
      "Project created",
      "Softlight Demo",
      "created successfully",
    ],
    affordances: [
      "Success toast notification",
      "Project appears in list",
    ],
    // no formValues for this step
  };

  // 2) Fake snapshot summary where those signals clearly appear
  const snapshotSummary: SnapshotSummary = {
    url: "https://example.com/projects",
    headings: ["Projects", "Softlight Demo"],
    hasModal: false,
    dialogs: [
      {
        title: null,
        textSnippet: "Project created successfully.",
      },
    ],
    primaryButtons: ["New project", "Import projects"],
    otherClickables: ["Softlight Demo", "Settings", "Help"],
    inputs: [],
  };

  console.log("=== Test: checkStepCompletion ===");
  console.log("Step goal:", step.goal);
  console.log("Snapshot URL:", snapshotSummary.url);
  console.log("Headings:", snapshotSummary.headings);
  console.log(
    "Dialogs:",
    snapshotSummary.dialogs.map((d) => d.textSnippet)
  );
  console.log("Other clickables:", snapshotSummary.otherClickables);
  console.log("---------------------------------------------------\n");

  try {
    const result = await checkStepCompletion(step, snapshotSummary, {
      model: "gpt-4.1-mini",
    });

    console.log("Completed?", result.completed);
    console.log("\nHard signals:");
    for (const s of result.hardSignals) {
      console.log("  -", s);
    }

    console.log("\nLLM reasons:");
    for (const r of result.reasons) {
      console.log("  -", r);
    }
  } catch (err) {
    console.error("Error while checking step completion:", err);
    process.exit(1);
  }
}

main();
