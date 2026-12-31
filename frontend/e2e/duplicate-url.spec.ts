import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

const TITLE = "같은 GitHub 주소로 등록한 프로그램이 있습니다";

async function fillNew(page: Page, name: string, url: string) {
  await page.goto("/programs/new");
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("같은 주소 확인");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await page.getByLabel("GitHub 주소").fill(url);
  await page.getByRole("button", { name: "프로그램 등록" }).click();
}

/** 이슈 #9: 같은 GitHub 주소를 알리고, 확인했을 때만 저장한다. */
test("같은 GitHub 주소를 알리고 확인한 뒤 저장한다", async ({ page }, testInfo) => {
  const size = testInfo.project.name;
  const repo = `https://github.com/example/e2e-${size}-${Date.now()}`;
  const heading = (name: string) => page.getByRole("heading", { level: 1, name, exact: true });
  const notice = page.getByRole("alert").filter({ hasText: TITLE });
  const [first, second, third] = [`첫째 ${size}`, `둘째 ${size}`, `셋째 ${size}`];

  await fillNew(page, first, repo);
  await expect(heading(first)).toBeVisible();
  const firstPath = new URL(page.url()).pathname;

  // 등록: 표기가 달라도 알리고, 확인하면 저장한다.
  await fillNew(page, second, `${repo}/tree/main`);
  await expect(notice).toBeFocused();
  const link = notice.getByRole("link", { name: `${first} · 로컬 프로그램 · 등록자 시험 회원` });
  await expect(link).toHaveAttribute("href", firstPath);
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
  await notice.getByRole("button", { name: "그래도 등록" }).click();
  await expect(heading(second)).toBeVisible();

  // 등록: 주소를 고치면 안내가 사라지고 확인 없이 저장된다.
  await fillNew(page, third, repo);
  await expect(notice.getByRole("link")).toHaveCount(2);
  await notice.getByRole("button", { name: "주소 고치기" }).click();
  await expect(page.getByLabel("GitHub 주소")).toBeFocused();
  await page.getByLabel("GitHub 주소").fill(`${repo}-3`);
  await expect(notice).toBeHidden();
  await page.getByRole("button", { name: "프로그램 등록" }).click();
  await expect(heading(third)).toBeVisible();

  // 수정: 같은 주소로 바꾸면 다시 알린다.
  await page.getByRole("link", { name: "수정" }).click();
  await page.getByLabel("GitHub 주소").fill(repo);
  await page.getByRole("button", { name: "저장" }).click();
  await expect(notice).toBeFocused();
  await notice.getByRole("button", { name: "그래도 저장" }).click();
  await expect(heading(third)).toBeVisible();
  await expect(page.getByText("저장했습니다.")).toBeVisible();
});

async function logIn(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/login", { data: { email, password } });
  expect(response.ok()).toBe(true);
}

/** 정지할 수 있는 다른 회원. 가입 횟수에 한도가 있어 화면 너비가 달라도 함께 쓴다. */
async function activateOwner(admin: APIRequestContext, owner: APIRequestContext) {
  const email = "e2e-duplicate-owner@example.com";
  const find = async () => {
    const response = await admin.get(`/api/admin/users?q=${email}`);
    const { items } = (await response.json()) as { items: { id: string; email: string }[] };
    return items.find((user) => user.email === email)?.id;
  };
  let id = await find();
  if (!id) {
    const data = { name: "숨은 소유자", email, password };
    expect((await owner.post("/api/auth/signup", { data })).ok()).toBe(true);
    id = (await find())!;
  }
  const setStatus = async (status: "active" | "suspended") => {
    const response = await admin.patch(`/api/admin/users/${id}`, { data: { status } });
    expect(response.ok()).toBe(true);
  };
  await setStatus("active");
  await logIn(owner, email);
  return { suspend: () => setStatus("suspended") };
}

/** 이슈 #9: 볼 수 없는 프로그램과 주소가 겹쳐도 회원에게는 티가 나지 않고, 관리자에게는 알린다. */
test("볼 수 없는 프로그램의 주소는 관리자에게만 알린다", async ({ page, browser }, testInfo) => {
  test.slow();
  const { baseURL, viewport } = testInfo.project.use;
  const newContext = () =>
    browser.newContext({
      baseURL,
      viewport,
      extraHTTPHeaders,
      // 프로젝트의 로그인 상태를 물려받지 않게 비운다.
      storageState: { cookies: [], origins: [] },
    });
  const owner = await newContext();
  const admin = await newContext();
  await logIn(admin.request, adminEmail);
  const { suspend } = await activateOwner(admin.request, owner.request);

  const run = `${testInfo.project.name}-${Date.now()}`;
  const repo = (key: string) => `https://github.com/example/${key}-${run}`;
  const hiddenName = (key: string) => `숨긴 ${key} ${run}`;
  for (const [key, visibility] of [
    ["private-new", "private"],
    ["private-edit", "private"],
    ["suspended-new", "public"],
    ["suspended-edit", "public"],
  ] as const) {
    const response = await owner.request.post("/api/programs", {
      data: {
        name: hiddenName(key),
        type: "local",
        summary: "다른 회원의 프로그램",
        status: "operating",
        visibility,
        github_url: repo(key),
      },
    });
    expect(response.status()).toBe(201);
  }

  const heading = (target: Page, name: string) =>
    target.getByRole("heading", { level: 1, name, exact: true });
  const notice = (target: Page) => target.getByRole("alert").filter({ hasText: TITLE });
  /** `act`가 일으킨 저장 요청의 본문과 응답 */
  const saving = async (target: Page, act: () => Promise<void>) => {
    const answer = target.waitForResponse(
      (response) =>
        response.url().includes("/api/programs") &&
        !response.url().endsWith("/views") && // 상세를 열면 저절로 보낸다.
        ["POST", "PATCH"].includes(response.request().method()),
    );
    await act();
    const response = await answer;
    return {
      status: response.status(),
      sent: response.request().postDataJSON() as Record<string, unknown>,
      text: await response.text(),
    };
  };
  const edit = async (target: Page, url: string) => {
    await target.getByRole("link", { name: "수정" }).click();
    await target.getByLabel("GitHub 주소").fill(url);
    await target.getByRole("button", { name: "저장" }).click();
  };

  await test.step("회원: 정지하기 전의 전체 공개 프로그램은 알린다", async () => {
    const draft = await page.context().newPage();
    const asked = await saving(draft, () => fillNew(draft, `보임 ${run}`, repo("suspended-new")));
    expect(asked.status).toBe(409);
    await expect(notice(draft).getByRole("link")).toHaveText(
      `${hiddenName("suspended-new")} · 로컬 프로그램 · 등록자 숨은 소유자 (새 탭)`,
    );
    await draft.close();
  });
  await suspend();

  const paths: Record<string, string> = {};
  for (const kind of ["private", "suspended"]) {
    const name = `내 ${kind} ${run}`;
    for (const [key, status, act] of [
      [`${kind}-new`, 201, () => fillNew(page, name, repo(`${kind}-new`))],
      [`${kind}-edit`, 200, () => edit(page, repo(`${kind}-edit`))],
    ] as const) {
      await test.step(`회원: ${key}는 묻지 않고 저장된다`, async () => {
        const saved = await saving(page, act);
        expect(saved.status).toBe(status);
        expect(saved.sent).not.toHaveProperty("confirm_duplicate");
        expect(saved.text).not.toMatch(/숨긴|숨은 소유자/);
        await expect(heading(page, name)).toBeVisible();
        await expect(page.getByText(TITLE)).toHaveCount(0);
        await expect(page.getByText(/숨긴|숨은 소유자/)).toHaveCount(0);
      });
    }
    paths[kind] = new URL(page.url()).pathname;
  }

  const adminPage = await admin.newPage();
  for (const kind of ["private", "suspended"]) {
    const hidden = hiddenName(`${kind}-new`);
    const link = notice(adminPage).getByRole("link", { name: hidden });

    await test.step(`관리자: ${kind} 프로그램을 알리고, 확인하면 등록한다`, async () => {
      const name = `관리자 ${kind} ${run}`;
      const asked = await saving(adminPage, () => fillNew(adminPage, name, repo(`${kind}-new`)));
      expect(asked.status).toBe(409);
      await expect(notice(adminPage)).toBeFocused();
      const popup = adminPage.waitForEvent("popup");
      await link.click();
      await expect(heading(await popup, hidden)).toBeVisible();

      const confirmed = await saving(adminPage, () =>
        notice(adminPage).getByRole("button", { name: "그래도 등록" }).click(),
      );
      expect(confirmed.status).toBe(201);
      expect(confirmed.sent).toEqual({ ...asked.sent, confirm_duplicate: true });
      await expect(heading(adminPage, name)).toBeVisible();
    });

    await test.step(`관리자: 회원의 프로그램을 고칠 때도 ${kind} 프로그램을 알린다`, async () => {
      await adminPage.goto(paths[kind]!);
      const asked = await saving(adminPage, () => edit(adminPage, repo(`${kind}-new`)));
      expect(asked.status).toBe(409);
      await expect(link).toBeVisible();

      await notice(adminPage).getByRole("button", { name: "주소 고치기" }).click();
      await expect(adminPage.getByLabel("GitHub 주소")).toBeFocused();
      await adminPage.getByLabel("GitHub 주소").fill(repo(`${kind}-fixed`));
      await expect(notice(adminPage)).toHaveCount(0);
      const fixed = await saving(adminPage, () =>
        adminPage.getByRole("button", { name: "저장" }).click(),
      );
      expect(fixed.status).toBe(200);
      expect(fixed.sent).not.toHaveProperty("confirm_duplicate");
      await expect(adminPage.getByText("저장했습니다.")).toBeVisible();
    });
  }

  await Promise.all([owner.close(), admin.close()]);
});
