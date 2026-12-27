import { randomUUID } from "node:crypto";

import { defineConfig, devices } from "@playwright/test";

const port = Number(process.env.E2E_PORT ?? 8099);
if (!Number.isInteger(port)) throw new Error("E2E_PORT는 숫자여야 합니다.");
const baseURL = `http://localhost:${port}`;

// 실행할 때마다 새로 만드는 계정이다. 시험 프로세스와 서버가 환경 변수로 물려받는다.
process.env.E2E_PASSWORD ??= randomUUID();
process.env.E2E_ADMIN_EMAIL ??= "e2e-admin@example.com";
process.env.E2E_ORIGIN = baseURL;
process.env.E2E_PORT = String(port);
// 가짜 GitHub. 받은 요청을 시험이 여기서 읽는다.
process.env.E2E_GITHUB_PORT = String(port + 10_000);

// 포트가 다른 실행끼리 결과와 로그인 정보를 지우지 않게 나눈다. 데이터베이스는 server.py가 나눈다.
const outputDir = `test-results/${port}`;
process.env.E2E_MEMBER_STATE = `${outputDir}/.auth/member.json`;

const browser = { ...devices["Desktop Chrome"], channel: process.env.E2E_CHANNEL };
const signedIn = { storageState: process.env.E2E_MEMBER_STATE };

export default defineConfig({
  testDir: "e2e",
  outputDir,
  // 서버와 DB가 하나이므로 차례로 실행한다.
  workers: 1,
  forbidOnly: Boolean(process.env.CI),
  reporter: "list",
  use: { baseURL, locale: "ko-KR", trace: "retain-on-failure" },
  projects: [
    { name: "setup", testMatch: "*.setup.ts", use: browser },
    {
      name: "360px",
      dependencies: ["setup"],
      use: { ...browser, ...signedIn, viewport: { width: 360, height: 740 } },
    },
    {
      name: "1280px",
      dependencies: ["setup"],
      use: { ...browser, ...signedIn, viewport: { width: 1280, height: 800 } },
    },
  ],
  webServer: {
    command: "uv run --frozen --project ../backend python e2e/server.py",
    url: `${baseURL}/api/health`,
    // 이전 서버에는 다른 비밀번호의 계정이 있다.
    reuseExistingServer: false,
    timeout: 60_000,
  },
});
