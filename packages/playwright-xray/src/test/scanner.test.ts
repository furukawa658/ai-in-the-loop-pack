import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import test from "node:test";
import {
  repairPlaywright,
  scanPlaywright,
  validatePlaywrightMutation
} from "../scanner.js";

const fixture = `
import { test, expect } from '@playwright/test';

test('checkout', async ({ page }) => {
  await page.goto('/checkout');
  page.click('[data-testid="submit"]');
  await page.waitForTimeout(2500);
  await page.waitForLoadState('networkidle');
  const status = page.locator('div > section > ul > li:nth-child(2)');
  const submit = page.getByRole('button', { name: 'Submit' });
  expect(await status.isVisible()).toBe(true);
  expect.soft(status).toBeVisible();
  await page.$('.legacy');
  expect(true).toBe(true);
  await page.click('#trigger');
  await page.waitForResponse(/api/);
  test.setTimeout(60000);
});

test.skip('temporarily disabled', async ({ page }) => {
  await expect(page).toHaveTitle('Checkout');
});
`;

test("reports PW-001 through PW-011", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "playwright-xray-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "checkout.spec.ts");
  await writeFile(file, fixture, "utf8");

  const result = await scanPlaywright(file);
  const codes = new Set(result.anomalies.map((item) => item.code));
  for (let index = 1; index <= 11; index += 1) {
    assert.ok(
      codes.has(`PW-${String(index).padStart(3, "0")}`),
      `missing PW-${index}; detected ${[...codes].join(", ")}`
    );
  }
  assert.equal(result.domain, "playwright-tests");
  assert.equal(result.provider, "playwright-xray");
  assert.ok(result.anomalies.every((item) => item.location?.line));
});

test("detects and repairs floating Playwright promise chains", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "playwright-xray-chain-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "chain.spec.ts");
  await writeFile(file, `
import { test } from '@playwright/test';
test('chain', async ({ page }) => {
  page.click('#next').then(() => page.fill('#name', 'Ada'));
});
`, "utf8");

  const before = await scanPlaywright(file);
  assert.ok(before.anomalies.some((item) => item.code === "PW-003"));
  const repaired = await repairPlaywright(file);
  assert.equal(repaired.modified, true);
  assert.match(await readFile(file, "utf8"), /await page\.click\('#next'\)\.then\(\(\) => page\.fill/);
});

test("applies bounded repairs and rejects test weakening", async (t) => {
  const directory = await mkdtemp(path.join(os.tmpdir(), "playwright-xray-repair-"));
  t.after(() => rm(directory, { recursive: true, force: true }));
  const file = path.join(directory, "login.spec.ts");
  await writeFile(file, `
import { test, expect } from '@playwright/test';
test('login', async ({ page }) => {
  page.locator('[data-testid="login"]').click();
  expect(await page.locator('#status').isVisible()).toBe(true);
});
test.only('isolated', async () => { expect(false).toBe(false); });
`, "utf8");

  const repaired = await repairPlaywright(file);
  const source = await readFile(file, "utf8");
  assert.equal(repaired.modified, true);
  assert.match(source, /await page\.getByTestId\('login'\)\.click\(\)/);
  assert.match(source, /await expect\(page\.locator\('#status'\)\)\.toBeVisible\(\)/);
  assert.doesNotMatch(source, /test\.only/);
  assert.equal(repaired.guard.allowed, true);
  assert.equal(repaired.after.summary.errorCount, 1);

  const weakened = validatePlaywrightMutation(fixture, fixture.replace("expect(true).toBe(true);", "test.skip();"));
  assert.equal(weakened.allowed, false);
  assert.ok(weakened.violations.some((item) => item.includes("Assertion count decreased")));
  assert.ok(weakened.violations.some((item) => item.includes("Skip count increased")));
});
