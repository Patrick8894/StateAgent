# Softlight UI State Capture Agent

This repository implements an automated **UI state capture agent** designed for the Softlight Engineering Take‑Home Assignment.

The system observes live web applications (e.g., **Linear**, **Notion**) and autonomously:
- Understands tasks in natural language  
- Plans multi-step workflows  
- Navigates the actual app automatically  
- Detects meaningful UI state transitions (even without URLs)  
- Captures screenshots + metadata into a **dataset**  
- Uses a hybrid deterministic + LLM architecture

The architecture is modular and generalizable across many apps.

---

# 🚀 Features

### ✅ Multi-step Task Planning (LLM)
Given:  
`app = "Linear"`  
`taskText = "Create a new project called Softlight Demo"`  

The planner outputs:  
- Steps  
- Goals  
- Success signals  
- Form values  
- Affordances  

### ✅ Real-time DOM Understanding
`browseAndCurate` extracts:
- Headings  
- Dialogs  
- Clickables  
- Input fields  
- Structure fingerprint  

…then curates executable **candidate actions**.

### ✅ LLM-Guided Action Selection
`llmActionDecision` chooses:
- Primary action  
- Fallback action  
- Explanation  

### ✅ Playwright-Based Execution
- Clicks  
- Types  
- Scrolls  
- Resnapshots after each action  

### ✅ UI State Detection (URL-independent)
`stateDetector` identifies:
- Page states  
- Modal states  
- Form states  
- Success states  
- Other layout changes  

### ✅ Dataset Generation
`datasetWriter` writes:
```
dataset/<taskId>/step-<stepId>/<index>-<stateType>/
   screenshot.png
   metadata.json
   modal.png (optional)
```

### ✅ End‑to‑End Automation
`runTask.ts` ties everything together into an autonomous agent.

---

# 📂 Project Structure

```
src/
  planner.ts
  browseAndCurate.ts
  snapshotSummary.ts
  llmActionDecision.ts
  actionExecutor.ts
  stateDetector.ts
  stepCompletionChecker.ts
  datasetWriter.ts
  runTask.ts
  types.ts

test/
  testBrowseAndCurate.ts
  testLlmActionDecision.ts
  testStepCompletionChecker.ts
  testPlanner.ts

dataset/   (auto-generated)
README.md
```

---

# 🧪 Test Scripts

Before running tests, set:

```bash
export OPENAI_API_KEY=sk-....
```

### 1. Browse & Curate Test
Inspect snapshot extraction + candidate generation:
```bash
npx ts-node test/testBrowseAndCurate.ts
```

### 2. LLM Action Decision Test
Check LLM's ability to choose the correct UI action:
```bash
npx ts-node test/testLlmActionDecision.ts
```

### 3. Step Completion Checker Test
Verify which snapshot completes a step:
```bash
npx ts-node test/testStepCompletionChecker.ts
```

### 4. Planner Test
Generate steps from a natural-language task:
```bash
npx ts-node test/testPlanner.ts
```

---

# 🕹️ Running the Full Agent

Example:

```bash
npx ts-node src/runTask.ts "Linear" "https://linear.app/YOUR_TEAM" "Create a new project called Softlight Demo"
```

The agent will:
1. Generate a step-by-step plan  
2. Open Playwright  
3. Autonomously navigate the app  
4. Detect meaningful UI states  
5. Save screenshots + metadata to `dataset/`  
6. Print a JSON report  

---

# 📦 Dataset Output Example

```
dataset/linear_create_a_new_project/
  step-s1/
    0001-page/
      screenshot.png
      metadata.json
    0002-modal/
      screenshot.png
      modal.png
      metadata.json
  step-s2/
    ...
```

Each `metadata.json` includes:
- Task/step info  
- Action taken  
- Snapshot fingerprint  
- Dialogs  
- Headings  
- State detection reasons  
