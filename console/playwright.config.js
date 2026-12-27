import { defineConfig } from "@playwright/test";

const live = process.env.CHATENGINE_LIVE_TEST === "1";
const port = live ? 4173 : 5175;
const baseURL = `http://127.0.0.1:${port}`;

export default defineConfig({
  testDir: "./tests",
  ...(live
    ? { testMatch: "**/live-api.spec.js" }
    : { testIgnore: "**/live-api.spec.js" }),
  fullyParallel: true,
  use: {
    baseURL,
    headless: true,
    viewport: { width: 1440, height: 1000 },
    trace: live ? "off" : "retain-on-failure",
  },
  webServer: {
    command: live
      ? `npm run build && npm run preview -- --port ${port} --strictPort`
      : `npm run dev -- --port ${port} --strictPort`,
    url: baseURL,
    reuseExistingServer: false,
    env: live
      ? {}
      : {
          VITE_QWEN_API_URL: "http://localhost:3002",
          VITE_CODEX_API_URL: "http://localhost:3003",
        },
  },
});
