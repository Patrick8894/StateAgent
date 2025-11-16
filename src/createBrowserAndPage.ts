import { Browser, BrowserContext, chromium, Page } from "playwright";
import { waitForDomStable } from "./util/waitForDomStable";
import path from "path";
import fs from "fs";

/**
 * Configuration for a single browse+curate run
 */
export interface BrowseConfig {
  startUrl: string;
  headless?: boolean;
  /**
   * Optional login or setup function (e.g. authenticate user) before snapshot.
   * This lets you plug in app-specific login logic without baking it into this file.
   */
  loginFn?: (page: Page) => Promise<void>;
}

/**
 * Return the path to the shared session file, if it exists.
 * We use a single global session for all apps: auth/session.json
 */
function getSharedStorageStatePath(): string | null {
  const authDir = path.join(process.cwd(), "auth");
  const statePath = path.join(authDir, "session.json");
  if (fs.existsSync(statePath)) {
    return statePath;
  }
  return null;
}

/**
 * Launch a browser and open a page at the given URL.
 * If a shared login session exists in ./auth/session.json, it will be loaded.
 */
export async function createBrowserAndPage(
  config: BrowseConfig
): Promise<{ context: BrowserContext; browser: Browser; page: Page }> {
  const browser = await chromium.launch({
    headless: config.headless ?? true,
  });

  const sharedStatePath = getSharedStorageStatePath();
  let context: BrowserContext;

  if (sharedStatePath) {
    console.log(
      `[createBrowserAndPage] Using shared storage state: ${sharedStatePath}`
    );
    context = await browser.newContext({ storageState: sharedStatePath });
  } else {
    context = await browser.newContext();
  }

  const page = await context.newPage();

  if (config.loginFn) {
    await config.loginFn(page);
  }

  await page.goto(config.startUrl, {
    waitUntil: "domcontentloaded", // or "load"
    timeout: 90_000,
  });

  await waitForDomStable(page, 3000, 15000);

  return { context, browser, page };
}

if (require.main === module) {
  console.log(
    "createBrowserAndPage.ts is intended to be used by the main agent loop.\n" +
      "Create a separate test file (e.g. testCreateBrowserAndPage.ts) to run it against a real page."
  );
}