// src/testPlanner.ts

import { generatePlanForTask } from "../src/planner";

async function main() {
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

    console.log("=== Generated Plan ===");
    console.log(JSON.stringify(plan, null, 2));
  } catch (err) {
    console.error("Error generating plan:", err);
    process.exit(1);
  }
}

main();
