import { tmpdir } from "node:os";
import { join } from "node:path";
import { defineConfig, devices } from "@playwright/test";

// ui: 빌드한 화면을 대역 API(page.route)로 확인한다.
// app: tests/e2e 는 자체 서버를 띄워 실제 업무 서버까지 확인한다.
// 다른 실행이 포트를 쓰면 AR_UI_PORT 로 바꾼다.
const UI_PORT = Number(process.env.AR_UI_PORT ?? 5176);
const UI_URL = `http://127.0.0.1:${UI_PORT}`;
// 실제 서버가 쓰는 web/dist 를 건드리지 않도록 임시 폴더에 빌드한다.
const UI_DIST = join(tmpdir(), `receivables-ui-dist-${UI_PORT}`);

export default defineConfig({
  reporter: "list",
  fullyParallel: true,
  projects: [
    { name: "ui", testDir: "tests/e2e-ui", use: { ...devices["Desktop Chrome"], baseURL: UI_URL, locale: "ko-KR", timezoneId: "Asia/Seoul" } },
    { name: "app", testDir: "tests/e2e", use: { ...devices["Desktop Chrome"], locale: "ko-KR", timezoneId: "Asia/Seoul" } },
  ],
  webServer: {
    command: `npx vite build web --outDir "${UI_DIST}" --emptyOutDir && npx vite preview web --outDir "${UI_DIST}" --host 127.0.0.1 --port ${UI_PORT} --strictPort`,
    url: UI_URL,
    reuseExistingServer: false,
  },
});
