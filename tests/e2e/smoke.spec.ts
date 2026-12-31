import { expect, test } from "@playwright/test";

// Facts that need no blockchain: the real app boots under its strict CSP, renders the real product at both sizes,
// and never overflows. Wallet/withdrawal behaviour is verified against Testnet by the live checklist, not here.
test("home is the real product, loads cleanly, and fits the viewport", async ({ page }) => {
  const problems: string[] = [];
  page.on("console", (m) => { if (m.type() === "error" && !/Failed to load resource/.test(m.text())) problems.push(m.text()); });
  page.on("pageerror", (e) => problems.push(e.message));
  await page.goto("/");
  await expect(page.getByRole("heading", { level: 1 })).toHaveText("Withdraw from your passkey wallet.");
  await expect(page.getByRole("button", { name: /Create passkey wallet/ })).toBeVisible();
  await expect(page.getByRole("button", { name: /Connect existing wallet/ })).toBeVisible();
  // Live network status: "Testnet" when reachable, "Disconnected" / "Connecting" otherwise. Never a fake "online".
  await expect(page.locator(".topbar .net-status")).toHaveText(/Testnet|Connecting|Disconnected/);
  expect(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)).toBe(0);
  expect(problems, problems.join("\n")).toEqual([]);
});

test("the bundled typeface actually loads (CSP allows it)", async ({ page }) => {
  await page.goto("/");
  await page.evaluate(() => document.fonts.ready);
  expect(await page.evaluate(() => [...document.fonts].some((f) => f.status === "loaded"))).toBe(true);
});

test("security headers are present", async ({ request }) => {
  const r = await request.get("/");
  expect(r.headers()["content-security-policy"]).toContain("default-src 'self'");
});

test("diagnostics is a separate page, not the homepage", async ({ page }) => {
  await page.goto("/diagnostics");
  await expect(page.getByRole("heading", { name: "Diagnostics" })).toBeVisible();
  await page.goto("/");
  await expect(page.getByRole("heading", { name: "Diagnostics" })).toHaveCount(0);
});

test("preview route is not shipped", async ({ request }) => { expect((await request.get("/preview-tmp")).status()).toBe(404); });
