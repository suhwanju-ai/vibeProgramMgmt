import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";

import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

/*
 * 이슈 #19: 화면에 보이는 남은 횟수와 서버의 값이 같은지 확인한다.
 * 화면을 새로 열지 않고 이어서 해서, 화면이 스스로 고친 값을 본다.
 */

const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

let admin: APIRequestContext;
/** 모든 요청에 500으로 답하는 가짜 ModelDock */
let broken: Server;

const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
const github = (page: Page) => page.getByLabel("GitHub 주소");
const panel = (page: Page) => page.getByRole("region", { name: "GitHub로 초안 만들기" });
const live = (page: Page) => panel(page).getByRole("status");
const repo = (name: string) => `https://github.com/example/${name}-${Date.now()}`;

const PRIVATE = "비공개 저장소는 아직 자동 정리할 수 없습니다. 직접 입력해 등록해 주세요.";
const NO_SERVER = "GitHub 기본 정보만 채웠습니다.";
const USED_UP =
  "오늘 남은 자동 정리 횟수가 0회입니다. 내일 다시 하거나 직접 입력해 등록해 주세요.";

async function configure(baseUrl: string | null, dailyLimit: number) {
  const response = await admin.put("/api/admin/integrations", {
    data: {
      modeldock: {
        base_url: baseUrl,
        model: baseUrl && "e2e-model",
        timeout_seconds: 120,
        max_input_chars: 24_000,
      },
      limits: { import_daily_limit: dailyLimit, storage_user_quota_bytes: 2 * 1024 ** 3 },
    },
  });
  expect(response.ok()).toBe(true);
}

async function readQuota(page: Page) {
  const me = (await (await page.request.get("/api/me")).json()) as {
    imports: { remaining_today: number; daily_limit: number };
  };
  return { remaining: me.imports.remaining_today, limit: me.imports.daily_limit };
}

async function readStatus(page: Page, id: string) {
  const job = (await (await page.request.get(`/api/imports/${id}`)).json()) as { status: string };
  return job.status;
}

const jobId = (page: Page) => new URL(page.url()).searchParams.get("import")!;

/** 서버의 남은 횟수가 `remaining`이고 화면도 같은 값을 보여 준다. */
async function expectRemaining(page: Page, remaining: number) {
  const quota = await readQuota(page);
  expect(quota.remaining).toBe(remaining);
  await expect(
    panel(page).getByText(`오늘 ${quota.limit}회 중 ${remaining}회 남음`, { exact: true }),
  ).toBeVisible();
}

/** 버튼을 눌러 새 작업을 시작하고 ID를 준다. */
async function startWith(page: Page, name: string) {
  const answered = page.waitForResponse(
    (response) => response.url().endsWith("/api/imports") && response.status() === 202,
  );
  await button(page, name).click();
  const { id } = (await (await answered).json()) as { id: string };
  await expect(page).toHaveURL(new RegExp(`import=${id}$`));
  return id;
}

test.beforeEach(async ({ playwright, baseURL }) => {
  broken = createServer((request, response) => {
    request.resume();
    response.writeHead(500).end();
  });
  await new Promise<void>((resolve) => broken.listen(0, "127.0.0.1", resolve));
  // 회원의 쿠키를 물려받으면 관리자로 로그인할 때 회원의 로그인이 끝난다.
  admin = await playwright.request.newContext({
    baseURL,
    extraHTTPHeaders,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(login.ok()).toBe(true);
});

test.afterEach(async () => {
  await configure(null, 20);
  await admin.dispose();
  await new Promise((resolve) => broken.close(resolve));
});

test("실패, 다시 시도, 동의 대기, 취소, 부분 완료마다 화면과 서버의 남은 횟수가 같다", async ({
  page,
}) => {
  test.slow();
  await configure(null, 1000);
  const { remaining } = await readQuota(page);
  await page.goto("/programs/new");
  await expectRemaining(page, remaining);

  // 거절된 주소는 횟수를 쓰지 않는다.
  await github(page).fill("https://gitlab.com/a/b");
  await button(page, "자동 정리").click();
  await expect(panel(page).getByText(/^오류:/)).toBeVisible();
  await expectRemaining(page, remaining);

  await github(page).fill(repo("missing"));
  await startWith(page, "자동 정리");
  await expect(live(page)).toHaveText(/^자동 정리를 하지 못했습니다/);
  await expectRemaining(page, remaining - 1);

  await expect(button(page, "다시 시도")).toHaveAccessibleDescription(
    "오늘 횟수를 1회 더 씁니다.",
  );
  await startWith(page, "다시 시도");
  await expect(live(page)).toHaveText(/^자동 정리를 하지 못했습니다/);
  await expectRemaining(page, remaining - 2);

  await github(page).fill(repo("private"));
  const waiting = await startWith(page, "자동 정리");
  await expect(live(page)).toHaveText(PRIVATE);
  expect(await readStatus(page, waiting)).toBe("awaiting_consent");
  await expectRemaining(page, remaining - 3);

  // 새로 시작하면 동의를 기다리던 작업이 취소되지만, 쓴 횟수는 돌아오지 않는다.
  await github(page).fill(repo("next"));
  await startWith(page, "자동 정리");
  await expect(live(page)).toContainText(NO_SERVER);
  expect(await readStatus(page, waiting)).toBe("cancelled");
  await expectRemaining(page, remaining - 4);

  await page.goto(`/programs/new?import=${waiting}`);
  await expect(live(page)).toContainText("자동 정리가 취소되었습니다.");
  await expectRemaining(page, remaining - 4);
  await startWith(page, "다시 시도");
  await expect(live(page)).toHaveText(PRIVATE);
  await expectRemaining(page, remaining - 5);
});

test("ModelDock이 오류로 답해도 부분 초안으로 직접 등록할 수 있다", async ({ page }) => {
  await configure(`http://127.0.0.1:${(broken.address() as AddressInfo).port}`, 1000);
  const { remaining } = await readQuota(page);
  await page.goto("/programs/new");
  await github(page).fill(repo("broken"));
  const id = await startWith(page, "자동 정리");
  await expect(live(page)).toContainText(NO_SERVER);
  expect(await readStatus(page, id)).toBe("partial");
  await expectRemaining(page, remaining - 1);

  await expect(page.getByLabel("한 줄 소개")).toHaveValue("Photo organizer");
  await expect(page.getByLabel("버전")).toHaveValue("1.2.0");
  const name = `부분 초안 ${Date.now()}`;
  await page.getByLabel("이름").fill(name);
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await button(page, "프로그램 등록").click();
  await expect(page.getByRole("heading", { level: 1, name })).toBeVisible();
  await expect(page.getByText("Photo organizer")).toBeVisible();
});

test("다른 탭이 마지막 한 번을 쓰면 거절되고, 동의를 기다리던 작업은 그대로다", async ({
  page,
  context,
}) => {
  test.slow();
  await configure(null, 1000);
  const { limit, remaining } = await readQuota(page);
  await configure(null, limit - remaining + 1);
  await page.goto("/programs/new");
  await expectRemaining(page, 1);

  const other = await context.newPage();
  await other.goto("/programs/new");
  await github(other).fill(repo("private"));
  await startWith(other, "자동 정리");
  await expect(live(other)).toHaveText(PRIVATE);
  const waiting = jobId(other);

  await page.bringToFront();
  await github(page).fill(repo("late"));
  const refused = page.waitForResponse((response) => response.url().endsWith("/api/imports"));
  await button(page, "자동 정리").click();
  const response = await refused;
  expect(response.status()).toBe(429);
  const retryAfter = Number(response.headers()["retry-after"]);
  // 다음 한국 시간 0시까지. 시험 서버와 시계가 같다.
  const day = 86_400;
  const untilMidnight = day - ((Date.now() / 1000 + 9 * 3600) % day);
  expect(Math.abs(retryAfter - untilMidnight)).toBeLessThan(10);

  await expect(live(page)).toHaveText(USED_UP);
  await expectRemaining(page, 0);
  await expect(page).toHaveURL(/\/programs\/new$/);
  expect(await readStatus(page, waiting)).toBe("awaiting_consent");
  await other.close();
});
