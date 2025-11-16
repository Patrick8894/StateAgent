// src/checkTaskCompletion.ts
import { SnapshotSummary } from "./types";
import OpenAI from "openai";
import "dotenv/config";

export interface TaskCompletionResult {
  completed: boolean;
  reasons: string[];
}

export interface TaskCompletionOptions {
  model: string;
}

/**
 * Check whether the global task (goal instruction) is complete
 * given the latest snapshot summary.
 */
export async function checkTaskCompletion(
  taskText: string,
  summary: SnapshotSummary,
  options: TaskCompletionOptions
): Promise<TaskCompletionResult> {

  const prompt = `
You are an agent evaluating whether a UI automation task is complete.

TASK GOAL:
"${taskText}"

SNAPSHOT SUMMARY:
${JSON.stringify(summary, null, 2)}

QUESTION:
Based on the visible headings, dialogs, clickables, inputs, and UI text,
is the task already completed?

Respond in JSON with two fields:
{
  "completed": boolean,
  "reasons": [array of strings explaining why]
}
`;

  const client = new OpenAI({
      apiKey: process.env.OPENAI_API_KEY,
    });

  const response = await client.chat.completions.create({
    model: options.model,
    messages: [
      { role: "system", content: "You are a UI task completion evaluator." },
      { role: "user", content: prompt },
    ],
    temperature: 0,
  });

  const text = response.choices[0].message?.content ?? "{}";

  try {
    const parsed = JSON.parse(text);
    return {
      completed: Boolean(parsed.completed),
      reasons: Array.isArray(parsed.reasons) ? parsed.reasons : [],
    };
  } catch {
    return {
      completed: false,
      reasons: ["Could not parse LLM response"],
    };
  }
}
