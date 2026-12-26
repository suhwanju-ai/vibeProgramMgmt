import { type APIRequestContext, expect, type Page, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const extraHTTPHeaders = { Origin: process.env.E2E_ORIGIN! };

async function logIn(request: APIRequestContext, email: string) {
  const response = await request.post("/api/auth/login", { data: { email, password } });
  expect(response.ok()).toBe(true);
}

const zip = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(100, "z")]);

/** 설치 파일을 올리고, 그 주소를 여러 방식으로 부르는 함수를 준다. 화면에 받기 버튼은 #12에서 생긴다. */
async function uploadInstaller(owner: APIRequestContext, programPath: string) {
  const uploaded = await owner.post(`/api${programPath}/files?kind=installer&filename=a.zip`, {
    headers: extraHTTPHeaders,
    data: zip,
  });
  expect(uploaded.status()).toBe(201);
  const { id, sha256 } = (await uploaded.json()) as { id: string; sha256: string };

  return async function expectFile(viewer: APIRequestContext, canSee: boolean) {
    const get = (headers?: Record<string, string>) => viewer.get(`/api/files/${id}`, { headers });
    const whole = await get();
    const part = await get({ Range: "bytes=4-13" });
    const cached = await get({ "If-None-Match": `"${sha256}"` });
    expect([whole, part, cached].map((response) => response.status())).toEqual(
      canSee ? [200, 206, 304] : [404, 404, 404],
    );
    if (!canSee) return;
    expect(await whole.body()).toEqual(zip);
    expect(await part.body()).toEqual(zip.subarray(4, 14));
    expect(whole.headers()["content-disposition"]).toMatch(/^attachment;/);
    expect(whole.headers()["content-type"]).toBe("application/octet-stream");
  };
}

/** 이슈 #8, #10: 소유자가 화면에서 공개 범위를 바꾸면 방문자, 다른 회원, 관리자가 받는 화면과 파일이 달라진다. */
test("공개 범위를 바꾸면 볼 수 있는 사람이 달라진다", async ({ page, browser }, testInfo) => {
  const { baseURL, viewport } = testInfo.project.use;
  const options = { baseURL, viewport, extraHTTPHeaders };
  // 프로젝트의 로그인 상태를 물려받지 않게 비운다.
  const newContext = () =>
    browser.newContext({ ...options, storageState: { cookies: [], origins: [] } });
  const visitor = await newContext();
  const other = await newContext();
  const admin = await newContext();

  const email = `e2e-other-${testInfo.project.name}-${Date.now()}@example.com`;
  await logIn(admin.request, adminEmail);
  const signup = await other.request.post("/api/auth/signup", {
    data: { name: "다른 회원", email, password },
  });
  expect(signup.ok()).toBe(true);
  const users = await admin.request.get("/api/admin/users?status=pending");
  const { items } = (await users.json()) as { items: { id: string; email: string }[] };
  const { id } = items.find((user) => user.email === email)!;
  const approval = await admin.request.patch(`/api/admin/users/${id}`, {
    data: { status: "active" },
  });
  expect(approval.ok()).toBe(true);
  await logIn(other.request, email);

  const name = `공개 범위 ${testInfo.project.name}`;
  const heading = (target: Page, text: string) =>
    target.getByRole("heading", { level: 1, name: text });

  await page.goto("/programs/new");
  await page.getByRole("radio", { name: "로컬 프로그램" }).check();
  await page.getByLabel("이름").fill(name);
  await page.getByLabel("한 줄 소개").fill("보는 사람 확인");
  await page.getByLabel("상태").selectOption({ label: "운영 중" });
  await expect(
    page.getByText("관리자는 운영을 위해 비공개 프로그램도 볼 수 있습니다."),
  ).toBeVisible();
  // 공개 범위를 건드리지 않으면 비공개로 등록된다.
  await page.getByRole("button", { name: "프로그램 등록" }).click();
  await expect(heading(page, name)).toBeVisible();
  const path = new URL(page.url()).pathname;
  const expectFile = await uploadInstaller(page.request, path);

  const viewers = {
    visitor: await visitor.newPage(),
    other: await other.newPage(),
    admin: await admin.newPage(),
  };
  async function expectViewers(label: string, allowed: (keyof typeof viewers)[]) {
    await expect(page.getByText(label, { exact: true })).toBeVisible();
    for (const [who, target] of Object.entries(viewers)) {
      const canSee = allowed.includes(who as keyof typeof viewers);
      await test.step(`${label}: ${who} ${canSee ? "보임" : "404"}`, async () => {
        const answer = target.waitForResponse((response) =>
          response.url().endsWith(`/api${path}`),
        );
        await target.goto(path);
        expect((await answer).status()).toBe(canSee ? 200 : 404);
        await expect(heading(target, canSee ? name : "페이지를 찾을 수 없습니다")).toBeVisible();
        await expect(target.getByText(name)).toHaveCount(canSee ? 1 : 0);
        // 배지는 로그인한 사람에게만, 수정은 관리자에게만 보인다.
        await expect(target.getByText(label, { exact: true })).toHaveCount(
          canSee && who !== "visitor" ? 1 : 0,
        );
        await expect(target.getByRole("link", { name: "수정" })).toHaveCount(
          who === "admin" ? 1 : 0,
        );
        await expectFile(target.request, canSee);
      });
    }
  }
  async function change(label: string) {
    await page.getByRole("link", { name: "수정" }).click();
    await page.getByRole("radio", { name: label }).check();
    await page.getByRole("button", { name: "저장" }).click();
    await expect(heading(page, name)).toBeVisible();
  }

  await expectViewers("비공개", ["admin"]);
  await change("회원 공개");
  await expectViewers("회원 공개", ["other", "admin"]);
  await change("전체 공개");
  await expectViewers("전체 공개", ["visitor", "other", "admin"]);
  await change("비공개");
  await expectViewers("비공개", ["admin"]);

  await test.step("소유자를 정지하면 전체 공개 프로그램의 파일도 막힌다", async () => {
    const created = await other.request.post("/api/programs", {
      data: {
        name: `정지할 회원 ${testInfo.project.name}`,
        type: "local",
        summary: "파일 확인",
        status: "operating",
        visibility: "public",
      },
    });
    expect(created.status()).toBe(201);
    const program = (await created.json()) as { id: string };
    const expectOthersFile = await uploadInstaller(other.request, `/programs/${program.id}`);
    await expectOthersFile(visitor.request, true);
    await expectOthersFile(page.request, true);

    const suspended = await admin.request.patch(`/api/admin/users/${id}`, {
      data: { status: "suspended" },
    });
    expect(suspended.ok()).toBe(true);
    for (const viewer of [visitor, page, other]) await expectOthersFile(viewer.request, false);
    await expectOthersFile(admin.request, true);
  });

  await Promise.all([visitor.close(), other.close(), admin.close()]);
});
