import { Page } from "playwright";

/**
 * Wait until DOM stops changing for `stableDurationMs`.
 * Useful for SPAs where 'networkidle' never occurs.
 *
 * Example: await waitForDomStable(page, 500, 4000)
 */
export async function waitForDomStable(
  page: Page,
  stableDurationMs = 5000,
  maxWaitMs = 30000
) {
  let lastHtmlSize = 0;
  let stableCounter = 0;
  const interval = 100;
  const maxRetries = Math.ceil(maxWaitMs / interval);

  for (let i = 0; i < maxRetries; i++) {
    const html = await page.content();
    const currentSize = html.length;

    if (lastHtmlSize !== 0 && currentSize === lastHtmlSize) {
      stableCounter += interval;

      if (stableCounter >= stableDurationMs) {
        // DOM has been stable for the requested duration
        return;
      }
    } else {
      // Reset stability counter
      stableCounter = 0;
    }

    lastHtmlSize = currentSize;
    await page.waitForTimeout(interval);
  }

  // If we reached here, DOM never stabilized.
  // Not fatal—just means highly dynamic page.
  console.log(`[waitForDomStable] DOM did not fully stabilize within ${maxWaitMs}ms.`);
}
