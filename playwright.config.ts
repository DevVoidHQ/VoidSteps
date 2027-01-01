import { defineConfig, devices } from "@playwright/test";

export default defineConfig({
  testDir: "./e2e",
  fullyParallel: true,
  workers: process.env.CI ? 2 : undefined,
  use: { baseURL: "http://127.0.0.1:4173", trace: "retain-on-failure" },
  projects: [{ name: "chromium", use: { ...devices["Desktop Chrome"] } }],
  // Locally the preview belongs to Void. CI may manage its own process.
  webServer: process.env.CI
    ? {
        command: "pnpm preview --host 127.0.0.1 --port 4173 --strictPort",
        url: "http://127.0.0.1:4173",
        reuseExistingServer: false,
        // Starting it also builds the core, which is slow the first time.
        timeout: 300_000,
      }
    : undefined,
});
