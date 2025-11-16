# Softlight UI State Capture Agent

This repository implements an automated **UI state capture agent** designed for the Softlight Take‑Home Assignment.

The system observes live web applications (e.g., **Linear**, **Notion**) and autonomously:
- Understands tasks in natural language  
- Uses a **single global task loop** (no step-based planner)  
- Navigates the actual app automatically  
- Detects meaningful UI state transitions (including modal/dialog states without URLs)  
- Captures screenshots + metadata into a **dataset**  
- Uses a hybrid deterministic + LLM architecture

The agent is modular and generalizable across many apps.

---

# 🚀 Features

### ✅ Global Task-Driven Iterative Loop
Instead of generating a multi-step plan, the agent runs a **global iterative loop** (`runTask.ts`) that:
1. Takes the raw task text  
2. Summarizes the current UI snapshot  
3. Checks task completion  
4. Curates candidate actions  
5. Uses LLM to choose the best action  
6. Executes it via Playwright  
7. Detects state changes  
8. Captures meaningful UI states  
9. Repeats until completion or max iterations

This enables generalization to unseen apps or tasks with no hardcoded workflows.

### ✅ Real-time DOM Understanding
`getDomSnapshot` + `snapshotSummary` extract:
- Headings  
- Dialogs  
- Clickables  
- Input fields  
- Structure fingerprint  

These summaries drive candidate action curation and LLM reasoning.

### ✅ LLM‑Guided Action Selection
`llmActionDecision` chooses:
- Primary action  
- Input value (for type actions)  
- Explanation  

### ✅ Playwright-Based Execution
- Click  
- Type  
- Scroll  
- Wait for DOM stability  
- Resnapshot after each action  

### ✅ UI State Detection (URL‑Independent)
`stateDetector` identifies:
- Page layout changes  
- Modal/dialog states  
- Input field updates  
- Success flashes  
- Other meaningful state transitions  

### ✅ Dataset Generation
`datasetWriter` writes:

```
dataset/<taskId>/<iteration>-<stateType>/
   screenshot.png
   metadata.json
   modal.png (optional)
```

### ✅ End‑to‑End Global Agent Loop
`runTask.ts` ties everything together into a unified runtime system.

---

# 📂 Project Structure (Updated)

```
src/
  actionExecutor.ts
  checkTaskCompletion.ts
  createBrowserAndPage.ts
  curateCandidateActions.ts
  datasetWriter.ts
  getDomSnapshot.ts
  llmActionDecision.ts
  runTask.ts
  snapshotSummary.ts
  stateDetector.ts
  types.ts
  util/
    waitForDomStable.ts

test/
  testInteractiveAgent.ts   # Replaces individual component tests

scripts/
  saveLoginState.ts

auth/               (auto-generated login sessions)
dataset/            (auto-generated)
debug-screenshots/  (auto-generated)
README.md
```

---

# 🔐 Login Setup (Recommended)

Some applications (e.g., **Linear**, **Notion**) require login before the agent can navigate their UI.  
To keep things stable, this project uses **pre-saved Playwright login sessions** stored under `auth/`.

---

## 1. Save a Login Session (One-Time Per App)

```bash
npx ts-node scripts/saveLoginState.ts <url>
```

Examples:

```bash
npx ts-node scripts/saveLoginState.ts "https://linear.app/login"
npx ts-node scripts/saveLoginState.ts "https://www.notion.so/login"
```

### How it works:
1. A browser opens.
2. Log in manually.
3. Press **Enter** in the terminal.
4. A session file is saved under:

```
auth/session.json
```

---

# 🧪 Interactive Testing

Instead of individual component test files, the project now provides an **interactive, step-by-step testing CLI**:

```bash
npx ts-node test/testInteractiveAgent.ts
```

This allows you to:
- Load a login session  
- Open the start URL  
- Inspect curated actions  
- Execute one action at a time  
- View snapshots and state change detection  
- Run the agent fully or partially  

This is the recommended workflow for debugging and demos.

---

# 🕹️ Running the Full Agent

Example:

```bash
npx ts-node src/runTask.ts "Linear" "https://linear.app/YOUR_TEAM" "Create a new project called Softlight Demo"
```

The agent will:
1. Load login state  
2. Enter the global iterative loop  
3. Summarize each UI snapshot  
4. Check if the task is complete  
5. Curate actions  
6. Let the LLM decide  
7. Execute the action  
8. Capture meaningful UI states  
9. Repeat until success or timeout  

---

# 📦 Dataset Output Example

```
dataset/linear_create_project/
  0001-page/
    screenshot.png
    metadata.json
  0002-modal/
    screenshot.png
    modal.png
    metadata.json
  0003-success/
    screenshot.png
    metadata.json
```

Each `metadata.json` includes:
- Task text  
- Action taken  
- Snapshot fingerprint  
- Dialogs  
- Headings  
- State change signals  

---

# ✅ Summary

This version of the project:
- Removes step-based planner architecture  
- Replaces it with a **Powerful Global Iterative Task Loop**  
- Consolidates tests into one **interactive agent debugger**  
- Cleans up and simplifies the overall workflow  
- Improves generalization across arbitrary apps and tasks  
