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

  const browser = await chromium.launch({ headless: false });
  const context = await browser.newContext();
  const page = await context.newPage();

  console.log(`[saveLoginState] Opening: ${url}`);
  await page.goto(url, { waitUntil: "domcontentloaded" });

  console.log(
    "\n=================================================="
  );
  console.log("Log in manually in the browser window.");
  console.log("When you are fully logged in, come back here and press ENTER.");
  console.log("==================================================\n");

  process.stdin.setEncoding("utf-8");
  process.stdin.once("data", async () => {
    try {
      const authDir = path.join(process.cwd(), "auth");
      if (!fs.existsSync(authDir)) {
        fs.mkdirSync(authDir, { recursive: true });
      }

      const safeName = encodeURIComponent(url);
      const statePath = path.join(authDir, `${safeName}.json`);

      await context.storageState({ path: statePath });

      console.log(`[saveLoginState] Saved storage state to: ${statePath}`);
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
