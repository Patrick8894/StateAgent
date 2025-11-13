// src/datasetWriter.ts

import fs from "fs";
import path from "path";
import { Page } from "playwright";
import {
  DomSnapshot,
  CandidateAction,
  PlanStepContext,
} from "./types";
import { StateChangeResult } from "./stateDetector";

export interface DatasetWriterConfig {
  /** Base output directory (default: "dataset") */
  baseDir?: string;

  /** If true, logs file paths written. */
  debug?: boolean;

  /** If true, saves a cropped modal screenshot when a modal is detected. */
  saveModalCrop?: boolean;
}

/**
 * Ensure a directory exists (mkdir -p).
 */
function ensureDir(dir: string) {
  if (!fs.existsSync(dir)) {
    fs.mkdirSync(dir, { recursive: true });
  }
}

/**
 * Create a subdirectory with incrementing numeric index.
 * Example:
 *   first call → "0001-page"
 *   second call → "0002-modal"
 */
function getNextStateDir(base: string, stateType: string): string {
  ensureDir(base);
  const existing = fs
    .readdirSync(base)
    .filter((d) => /^\d{4}-/.test(d))
    .sort();

  const nextIndex =
    existing.length === 0
      ? 1
      : parseInt(existing[existing.length - 1].slice(0, 4)) + 1;

  const padded = nextIndex.toString().padStart(4, "0");
  return path.join(base, `${padded}-${stateType}`);
}

export interface WriteStateParams {
  taskId: string;               // e.g. "linear_create_project"
  planStep: PlanStepContext;    // stepId + goal
  action: CandidateAction | null; // action leading to this state
  snapshot: DomSnapshot;        // current snapshot
  change: StateChangeResult;    // from stateDetector
  page: Page;                   // for taking screenshot
  config?: DatasetWriterConfig;
}

/**
 * Main writer:
 * - Creates directory structure
 * - Writes screenshot + metadata.json
 */
export async function writeStateToDataset(params: WriteStateParams) {
  const { taskId, planStep, action, snapshot, change, page } = params;
  const config = params.config ?? {};
  const baseDir = config.baseDir ?? "dataset";

  // Directory structure:
  //
  // dataset/<taskId>/step-<stepId>/<stateIndex>-<stateType>/
  //
  const taskDir = path.join(baseDir, taskId);
  ensureDir(taskDir);

  const stepDir = path.join(taskDir, `step-${planStep.stepId}`);
  ensureDir(stepDir);

  const stateDir = getNextStateDir(stepDir, change.stateType);
  ensureDir(stateDir);

  // Screenshot path
  const screenshotPath = path.join(stateDir, "screenshot.png");

  // Capture full screenshot
  await page.screenshot({ path: screenshotPath, fullPage: true });

  // Optionally crop modal if present
  let modalCropPath: string | null = null;
  if (config.saveModalCrop && change.stateType === "modal") {
    if (snapshot.dialogs.length > 0) {
      const dlg = snapshot.dialogs[0];
      modalCropPath = path.join(stateDir, "modal.png");

      await page.screenshot({
        path: modalCropPath,
        clip: {
          x: dlg.bbox[0],
          y: dlg.bbox[1],
          width: dlg.bbox[2],
          height: dlg.bbox[3],
        },
      });
    }
  }

  // metadata.json content
  const metadata = {
    timestamp: new Date().toISOString(),
    taskId,
    step: {
      id: planStep.stepId,
      goal: planStep.goal,
      successSignals: planStep.successSignals,
      affordances: planStep.affordances,
      formValues: planStep.formValues ?? null,
    },
    action: action
      ? {
          kind: action.kind,
          elementId: (action as any).elementId ?? null,
          value: (action as any).value ?? null,
          direction: (action as any).direction ?? null,
          pixels: (action as any).pixels ?? null,
          score: action.score,
          reason: action.reason,
        }
      : null,
    snapshot: {
      url: snapshot.url,
      headings: snapshot.headings,
      dialogs: snapshot.dialogs.map((d) => ({
        title: d.title,
        text: d.text,
        bbox: d.bbox,
      })),
      structureFingerprint: snapshot.structureFingerprint,
    },
    state: {
      isNewState: change.isNewState,
      stateType: change.stateType,
      reasons: change.reasons,
      urlChanged: change.urlChanged,
      modalAppeared: change.modalAppeared,
      inputCountDelta: change.inputCountDelta,
      prevFingerprint: change.prevFingerprint,
      currFingerprint: change.currFingerprint,
    },
    screenshotPath,
    modalCropPath,
  };

  // Write metadata.json
  const metaPath = path.join(stateDir, "metadata.json");
  fs.writeFileSync(metaPath, JSON.stringify(metadata, null, 2), "utf8");

  if (config.debug) {
    console.log(`[DatasetWriter] Saved state: ${stateDir}`);
    console.log(`[DatasetWriter] Screenshot: ${screenshotPath}`);
    if (modalCropPath) console.log(`[DatasetWriter] Modal crop: ${modalCropPath}`);
  }

  return {
    stateDir,
    screenshotPath,
    metaPath,
    modalCropPath,
  };
}

/**
 * Optional CLI debug message
 */
if (require.main === module) {
  console.log(
    "datasetWriter.ts is a library module. Use it from your main loop or write a test harness."
  );
}
