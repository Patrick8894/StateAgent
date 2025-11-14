import { BrowseConfig, createBrowserAndPage, getDomSnapshot, curateCandidateActions } from "../src/browseAndCurate";
import { DomSnapshot, CandidateAction } from "../src/types";
import { PlanStepContext } from "../src/types";

/**
 * High-level helper: open the page, snapshot the DOM, and curate actions.
 *
 * In your larger system, you'd typically:
 *  - call Planner (LLM) to get PlanStepContext
 *  - call this browseAndCurate to get snapshot + candidates
 *  - feed snapshot summary + candidates into LLM for action choice
 */
export async function browseAndCurate(
  config: BrowseConfig,
  planStep: PlanStepContext
): Promise<{
  snapshot: DomSnapshot;
  candidates: CandidateAction[];
}> {
  const { browser, page } = await createBrowserAndPage(config);

  try {
    const snapshot = await getDomSnapshot(page);
    const candidates = curateCandidateActions(planStep, snapshot);
    return { snapshot, candidates };
  } finally {
    await browser.close();
  }
}

async function main() {
  // Choose ANY URL here — real testing will use Linear/Notion
  const startUrl = "https://google.com";

  // Dummy planner step for testing
  const step: PlanStepContext = {
    stepId: "s1",
    goal: "Find something that looks clickable",
    successSignals: ["Click", "Learn more", "More information"],
    affordances: [],        // required now because of shared type
    // formValues?: {}       // optional
  };

  console.log("Running browseAndCurate on:", startUrl);
  console.log("Goal:", step.goal);
  console.log("--------------------------------------------------");

  const result = await browseAndCurate(
    {
      startUrl,
      headless: false, // Set to true for headless
      loginFn: undefined, // Or provide your login function
    },
    step
  );

  const { snapshot, candidates } = result;

  console.log("\n=== DOM Snapshot ===");
  console.log("URL:", snapshot.url);
  console.log("Headings:", snapshot.headings);
  console.log("Visible clickables:", snapshot.clickables.length);
  console.log("Visible inputs:", snapshot.inputs.length);
  console.log("Dialogs detected:", snapshot.dialogs.length);
  console.log("Fingerprint:", snapshot.structureFingerprint);

  console.log("\n=== Curated Candidate Actions ===");
  for (const c of candidates) {
    console.log(
      `• ${c.kind.toUpperCase()} → score=${c.score} | reason=${c.reason}`
    );
  }

  console.log("\nDone.");
}

main().catch((err) => {
  console.error("Error in test run:", err);
  process.exit(1);
});
