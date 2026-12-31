import { defineConfig } from "@playwright/test";

/** Browser smoke tests run against a real production build (`npm run build` first). */
export default defineConfig({
  testDir: "tests/e2e", timeout: 30_000, retries: 0, reporter: "list",
  use: { baseURL: "http://localhost:3100" },
  webServer: { command: "npx next start -p 3100", url: "http://localhost:3100/api/health", reuseExistingServer: true, timeout: 60_000 },
  projects: [{ name: "desktop", use: { viewport: { width: 1360, height: 900 } } }, { name: "mobile", use: { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } }],
});
