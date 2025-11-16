// scripts/saveLoginState.ts

import { chromium } from "playwright";
import fs from "fs";
import path from "path";

async function main() {
  const url = process.argv[2];

  if (!url) {
    console.error("Usage: npx ts-node scripts/saveLoginState.ts <login-url>");
    process.exit(1);
  }

  let origin: string;
  try {
    origin = new URL(url).origin;
  } catch {
    console.error(`Invalid URL: ${url}`);
    process.exit(1);
  }

  const authDir = path.join(process.cwd(), "auth");
  const statePath = path.join(authDir, "session.json");

  if (!fs.existsSync(authDir)) {
    fs.mkdirSync(authDir, { recursive: true });
  }

  const hasExistingState = fs.existsSync(statePath);

  const browser = await chromium.launch({ headless: false });

  const context = hasExistingState
    ? await browser.newContext({ storageState: statePath })
    : await browser.newContext();

  const page = await context.newPage();

  console.log(`[saveLoginState] Opening: ${url}`);
  console.log(
    hasExistingState
      ? `[saveLoginState] Loaded existing shared session from: ${statePath}`
      : "[saveLoginState] No existing shared session found; starting fresh."
  );

  await page.goto(url, { waitUntil: "domcontentloaded" });

  console.log(
    "\n=================================================="
  );
  console.log(`Login URL: ${url}`);
  console.log(`Origin (for your info): ${origin}`);
  console.log("Log in manually in the browser window.");
  console.log("Navigate to your app's main UI so you're clearly logged in.");
  console.log("When you are fully logged in, come back here and press ENTER.");
  console.log("This will UPDATE auth/session.json (preserving previous apps).");
  console.log("==================================================\n");

  process.stdin.setEncoding("utf-8");
  process.stdin.once("data", async () => {
    try {
      const state = await context.storageState();

      fs.writeFileSync(statePath, JSON.stringify(state, null, 2), "utf8");

      console.log(`[saveLoginState] Saved shared storage state to: ${statePath}`);
      console.log(
        `[saveLoginState] Cookies count: ${state.cookies.length}`
      );
      const sampleDomains = Array.from(
        new Set(state.cookies.map((c) => c.domain))
      ).slice(0, 10);
      console.log(
        `[saveLoginState] Cookie domains (sample):`,
        sampleDomains
      );
    } catch (err) {
      console.error("[saveLoginState] Error saving storage state:", err);
    } finally {
      await browser.close();
      process.exit(0);
    }
  });
}

main().catch((err) => {
  console.error("[saveLoginState] Fatal error:", err);
  process.exit(1);
});
