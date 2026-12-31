import {
  type APIRequestContext,
  type Browser,
  type BrowserContext,
  expect,
  type Locator,
  type Page,
  test,
} from "@playwright/test";

/*
 * 이슈 #28: 즐겨찾기, 조회수와 다운로드 통계. 화면과 실제 서버를 이어서 본다.
 * 24시간이 지난 뒤와 세기 실패, 잠금은 backend/tests/test_usage.py가 본다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
const ZIP = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(2048, "z")]);
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);

interface Member {
  id: string;
  context: BrowserContext;
  request: APIRequestContext;
}
interface Item {
  id: string;
  is_favorite: boolean;
  stats: { view_count: number; download_count: number; favorite_count: number } | null;
  updated_at: string;
}

let contexts: BrowserContext[] = [];
let problems: string[] = [];
let serial = 0;
const unique = (kind: string) => `fav-${kind}-${Date.now().toString(36)}${++serial}`;

test.beforeEach(() => {
  problems = [];
});
test.afterEach(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  expect(problems).toEqual([]);
});

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const cards = (page: Page) => page.getByRole("main").getByRole("heading", { level: 2 });
const star = (page: Page, name: string) =>
  page.getByRole("button", { name: `${name} 즐겨찾기`, exact: true });
const status = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });
const isNarrow = () => test.info().project.use.viewport!.width < 768;

/** `token`이 없으면 방문자다. */
async function openContext(browser: Browser, token?: string): Promise<BrowserContext> {
  const { baseURL, viewport } = test.info().project.use;
  const context = await browser.newContext({
    baseURL,
    viewport,
    extraHTTPHeaders: headers,
    locale: "ko-KR",
    storageState: { cookies: [], origins: [] },
  });
  if (token) await context.addCookies([{ name: "session", value: token, url: baseURL! }]);
  contexts.push(context);
  return context;
}

/** 새 회원이라 다른 시험의 즐겨찾기와 섞이지 않는다. */
async function addMembers(browser: Browser, ...roles: string[]): Promise<Member[]> {
  const response = await fetch(`${control}/__members`, {
    method: "POST",
    body: JSON.stringify(
      roles.map((role) => {
        const name = unique(role);
        return { email: `${name}@example.com`, name, role };
      }),
    ),
  });
  expect(response.ok).toBe(true);
  const created = (await response.json()) as { id: string; token: string }[];
  return Promise.all(
    created.map(async ({ id, token }) => {
      const context = await openContext(browser, token);
      return { id, context, request: context.request };
    }),
  );
}

async function openPage(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  await page.goto(path);
  return page;
}

async function register(request: APIRequestContext, name: string, data: object = {}) {
  const response = await request.post("/api/programs", {
    data: {
      name,
      type: "local",
      summary: "즐겨찾기 시험",
      status: "operating",
      visibility: "public",
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as Item).id;
}

async function read(request: APIRequestContext, id: string): Promise<Item> {
  const response = await request.get(`/api/programs/${id}`);
  expect(response.status()).toBe(200);
  return (await response.json()) as Item;
}

async function setVisibility(request: APIRequestContext, id: string, visibility: string) {
  const { updated_at } = await read(request, id);
  const response = await request.patch(`/api/programs/${id}`, {
    data: { visibility, expected_updated_at: updated_at },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

/** 상세를 열고 조회 알림이 끝날 때까지 기다린다. */
async function openDetail(page: Page, id: string) {
  const reported = page.waitForResponse(
    (response) => response.url().endsWith(`/api/programs/${id}/views`),
  );
  await page.goto(`/programs/${id}`);
  expect((await reported).status()).toBe(204);
}

/** server.py가 만든 관리자. 관리자를 더 만들면 '마지막 관리자' 시험이 이 관리자를 정지시킨다. */
async function openAdmin(browser: Browser): Promise<Omit<Member, "id">> {
  const context = await openContext(browser);
  const response = await context.request.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(response.ok()).toBe(true);
  return { context, request: context.request };
}

/** 별을 누르고 서버가 저장할 때까지 기다린다. */
async function saved(page: Page, method: "PUT" | "DELETE", act: () => Promise<void>) {
  const answer = page.waitForResponse(
    (response) =>
      response.url().endsWith("/favorite") && response.request().method() === method,
  );
  await act();
  expect((await answer).status()).toBe(204);
}

async function tabTo(page: Page, target: Locator) {
  for (let count = 0; count < 60; count++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab으로 닿지 않습니다.");
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

test("키보드만으로 즐겨찾기를 켜고, 모아 보고, 끈다", async ({ browser }) => {
  const [owner, fan] = await addMembers(browser, "member", "member");
  const run = unique("key");
  const names = [`${run} 가`, `${run} 나`, `${run} 다`];
  for (const name of names) await register(owner!.request, name, { tags: ["정리"] });
  const listed = `/?q=${run}`;
  const order = async () => {
    const response = await fan!.request.get(`/api/programs?q=${run}`);
    return ((await response.json()) as { items: Item[] }).items.map((item) => [
      item.id,
      item.updated_at,
    ]);
  };
  const before = await order();

  const page = await openPage(fan!.context, "/my/favorites");
  await expect(status(page, "즐겨찾기한 프로그램이 없습니다.")).toBeVisible();
  await tabTo(page, page.getByRole("link", { name: "프로그램 둘러보기" }));
  await page.keyboard.press("Enter");
  await expect(heading(page, "프로그램")).toBeFocused();

  await page.goto(listed);
  await expect(cards(page)).toHaveText([...names].reverse());
  // 목록의 순서와 다르게 추가한다.
  for (const [name, key] of [
    [names[1]!, "Enter"],
    [names[2]!, "Space"],
    [names[0]!, "Enter"],
  ] as const) {
    const button = star(page, name);
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await page.getByRole("main").getByRole("heading", { level: 1 }).focus();
    await tabTo(page, button);
    expect(await button.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
      "none",
    );
    await saved(page, "PUT", () => page.keyboard.press(key));
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await expect(button).toBeFocused();
    await expect(status(page, "즐겨찾기에 추가했습니다.")).toHaveCount(1);
  }
  // 별 다음은 이름, 태그 순서다.
  await page.keyboard.press("Tab");
  await expect(page.getByRole("link", { name: names[0]!, exact: true })).toBeFocused();
  const box = (await star(page, names[0]!).boundingBox())!;
  expect(Math.min(box.width, box.height)).toBeGreaterThanOrEqual(44);
  await expectNoHorizontalScroll(page);
  expect(await order()).toEqual(before);

  // 앞에서 비어 있던 화면을 받아 둔 채로 다시 연다. 좁은 화면에는 탭이 없어 제목 아래 링크로 간다.
  const link = isNarrow()
    ? page.getByRole("main").getByRole("link", { name: "즐겨찾기", exact: true })
    : page.getByRole("navigation", { name: "주 메뉴" }).getByRole("link", { name: "즐겨찾기" });
  await tabTo(page, link);
  expect((await link.boundingBox())!.height).toBeGreaterThanOrEqual(44);
  await page.keyboard.press("Enter");
  await expect(heading(page, "즐겨찾기")).toBeFocused();
  await expect(cards(page)).toHaveText([names[0]!, names[2]!, names[1]!]);
  await expect(status(page, "프로그램 3개")).toBeVisible();
  await expectNoHorizontalScroll(page);

  await test.step("끈 카드는 남아 있어 바로 다시 켤 수 있다", async () => {
    const button = star(page, names[2]!);
    await tabTo(page, button);
    await saved(page, "DELETE", () => page.keyboard.press("Enter"));
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toBeFocused();
    await expect(status(page, "프로그램 2개")).toBeVisible();
    await expect(cards(page)).toHaveCount(3);
    await saved(page, "PUT", () => page.keyboard.press("Enter"));
    await expect(status(page, "프로그램 3개")).toBeVisible();
    await saved(page, "DELETE", () => page.keyboard.press("Enter"));
    await page.reload();
    await expect(cards(page)).toHaveText([names[0]!, names[1]!]);
  });

  await test.step("상세의 버튼도 같은 상태를 보여 준다", async () => {
    await tabTo(page, page.getByRole("link", { name: names[1]!, exact: true }));
    await page.keyboard.press("Enter");
    await expect(heading(page, names[1]!)).toBeFocused();
    const button = page.getByRole("button", { name: "즐겨찾기", exact: true });
    await expect(button).toHaveAttribute("aria-pressed", "true");
    await tabTo(page, button);
    await saved(page, "DELETE", () => page.keyboard.press("Space"));
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toBeFocused();
    await expectNoHorizontalScroll(page);
    await page.goto("/my/favorites");
    await expect(cards(page)).toHaveText([names[0]!]);
  });
});

test("조회와 다운로드를 한 번씩 세고 소유자와 관리자에게만 보여 준다", async ({ browser }) => {
  const [owner, fan] = await addMembers(browser, "member", "member");
  const admin = await openAdmin(browser);
  const visitor = await openContext(browser);
  const run = unique("stat");
  const id = await register(owner!.request, run);
  const newer = await register(owner!.request, `${run} 나중`);
  const upload = async (kind: string, filename: string, data: Buffer) => {
    const response = await owner!.request.post(
      `/api/programs/${id}/files?${new URLSearchParams({ kind, filename })}`,
      { headers: { "Content-Type": "application/octet-stream" }, data },
    );
    expect(response.status()).toBe(201);
    return (await response.json()) as { id: string; sha256: string };
  };
  await upload("screenshot", "a.png", PNG);
  const installer = await upload("installer", "a.zip", ZIP);
  await setVisibility(owner!.request, newer, "members"); // 가장 나중에 고친 것이 위에 온다.
  const { updated_at } = await read(owner!.request, id);
  const statsOf = async () => (await read(owner!.request, id)).stats;
  expect(await statsOf()).toEqual({ view_count: 0, download_count: 0, favorite_count: 0 });

  const fanPage = await openPage(fan!.context, "/");
  const visitorPage = await openPage(visitor, "/");
  for (const page of [fanPage, visitorPage]) {
    for (let count = 0; count < 2; count++) await openDetail(page, id);
    await expect(heading(page, run)).toBeVisible();
    await expect(page.getByRole("heading", { name: "이용 통계" })).toHaveCount(0);
  }
  await expect(visitorPage.getByRole("button", { name: /즐겨찾기/ })).toHaveCount(0);

  for (let count = 0; count < 2; count++) {
    const downloading = fanPage.waitForEvent("download");
    const link = fanPage.getByRole("link", { name: "다운로드", exact: true });
    await tabTo(fanPage, link);
    await fanPage.keyboard.press("Enter");
    await (await downloading).path();
  }
  const file = `/api/files/${installer.id}`;
  for (const start of [0, 100, 2000]) {
    const part = await fan!.request.get(file, { headers: { Range: `bytes=${start}-` } });
    expect(part.status()).toBe(206);
  }
  const cached = await visitor.request.get(file, {
    headers: { "If-None-Match": `"${installer.sha256}"` },
  });
  expect(cached.status()).toBe(304);
  await saved(fanPage, "PUT", () =>
    fanPage.getByRole("button", { name: "즐겨찾기", exact: true }).click(),
  );
  expect(await statsOf()).toEqual({ view_count: 2, download_count: 1, favorite_count: 1 });

  for (const viewer of [fan!.request, visitor.request]) {
    expect((await read(viewer, id)).stats).toBeNull();
    for (const path of ["/api/programs", "/api/me/programs", "/api/me/favorites"]) {
      if (viewer === visitor.request && path !== "/api/programs") continue;
      const { items } = (await (await viewer.get(`${path}?size=100`)).json()) as { items: Item[] };
      expect(items.every(({ stats }) => stats === null)).toBe(true);
    }
  }

  for (const { context } of [admin, owner!]) {
    const page = await openPage(context, "/");
    await openDetail(page, id);
    const panel = page.getByRole("region", { name: "이용 통계" });
    await expect(panel.getByRole("term")).toHaveText(["조회", "다운로드", "즐겨찾기"]);
    await expect(panel.getByRole("definition")).toHaveText(["2회", "1회", "1명"]);
    await expectNoHorizontalScroll(page);
    if (context !== owner!.context) continue;

    // 본인이 즐겨찾기하면 숫자를 다시 받는다.
    const button = page.getByRole("button", { name: "즐겨찾기", exact: true });
    await tabTo(page, button);
    await saved(page, "PUT", () => page.keyboard.press("Enter"));
    await expect(panel.getByRole("definition")).toHaveText(["2회", "1회", "2명"]);

    await page.goto("/my/programs");
    const card = (name: string) =>
      page.getByRole("listitem").filter({ has: page.getByRole("link", { name, exact: true }) });
    await expect(card(run).getByText("조회 2 · 다운로드 1 · 즐겨찾기 2")).toBeVisible();
    await expect(card(`${run} 나중`).getByText("조회 0 · 즐겨찾기 0")).toBeVisible();
    await expect(cards(page)).toHaveText([`${run} 나중`, run]);
    await expect(page.getByRole("button", { name: /즐겨찾기/ })).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    await page.goto(`/?q=${run}`);
    await expect(cards(page)).toHaveText([`${run} 나중`, run]);
    await expect(page.getByText(/조회 \d/)).toHaveCount(0);
  }
  expect((await read(owner!.request, id)).updated_at).toBe(updated_at);
});

test("동시에 처음 연 조회를 모두 센다", async ({ browser }) => {
  const people = await addMembers(browser, ...Array.from({ length: 8 }, () => "member"));
  const [owner, ...viewers] = people;
  const id = await register(owner!.request, unique("many"));
  const answers = await Promise.all(
    viewers.flatMap(({ request }) => [1, 2].map(() => request.post(`/api/programs/${id}/views`))),
  );
  expect(answers.every((answer) => answer.status() === 204)).toBe(true);
  expect((await read(owner!.request, id)).stats!.view_count).toBe(viewers.length);
});

test("볼 수 없게 되면 말없이 빠지고 되돌리면 돌아온다", async ({ browser }) => {
  const [owner, fan] = await addMembers(browser, "member", "member");
  const admin = await openAdmin(browser);
  const run = unique("hide");
  const id = await register(owner!.request, run);
  const page = await openPage(fan!.context, `/?q=${run}`);
  await saved(page, "PUT", () => star(page, run).click());

  const expectListed = async (listed: boolean) => {
    await page.goto("/my/favorites");
    await expect(
      status(page, listed ? "프로그램 1개" : "즐겨찾기한 프로그램이 없습니다."),
    ).toBeVisible();
    await expect(cards(page)).toHaveText(listed ? [run] : []);
    const response = await fan!.request.get("/api/me/favorites");
    expect(((await response.json()) as { total: number }).total).toBe(listed ? 1 : 0);
  };
  const setOwner = async (value: string) => {
    const response = await admin.request.patch(`/api/admin/users/${owner!.id}`, {
      data: { status: value },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };
  await expectListed(true);
  await setVisibility(owner!.request, id, "private");
  await expectListed(false);

  await test.step("숨은 것과 없는 것의 응답이 같다", async () => {
    const answer = async (method: string, path: string, target: string) => {
      const response = await fan!.request.fetch(`/api/programs/${target}/${path}`, { method });
      const text = await response.text();
      const body = text ? (JSON.parse(text) as { error: object }) : null;
      return [response.status(), body && { ...body.error, request_id: "" }];
    };
    const missing = "0198f000-0000-7000-8000-000000000000";
    for (const [method, path, code] of [
      ["PUT", "favorite", 404],
      ["POST", "views", 404],
      ["DELETE", "favorite", 204],
    ] as const) {
      const hidden = await answer(method, path, id);
      expect(hidden[0]).toBe(code);
      expect(hidden).toEqual(await answer(method, path, missing));
    }
    // 위의 해제는 숨은 동안에도 적용된다. 다시 공개해 추가해 둔다.
    await setVisibility(owner!.request, id, "members");
    await expectListed(false);
    expect((await fan!.request.put(`/api/programs/${id}/favorite`)).status()).toBe(204);
  });
  await setVisibility(owner!.request, id, "private");
  await expectListed(false);
  await setVisibility(owner!.request, id, "members");
  await expectListed(true);
  await setOwner("suspended");
  await expectListed(false);
  await setOwner("active");
  await expectListed(true);
});

test("방문자는 쓸 수 없고, 실패하면 별을 되돌린다", async ({ browser }) => {
  const [owner, fan] = await addMembers(browser, "member", "member");
  const visitor = await openContext(browser);
  const run = unique("fail");
  const id = await register(owner!.request, run);

  await test.step("방문자", async () => {
    const page = await openPage(visitor, `/?q=${run}`);
    await expect(cards(page)).toHaveText([run]);
    await expect(page.getByRole("button", { name: /즐겨찾기/ })).toHaveCount(0);
    await expect(page.getByRole("link", { name: "즐겨찾기" })).toHaveCount(0);
    await page.goto("/my/favorites");
    await expect(heading(page, "로그인")).toBeVisible();
    for (const answer of [
      await visitor.request.get("/api/me/favorites"),
      await visitor.request.put(`/api/programs/${id}/favorite`),
      await visitor.request.delete(`/api/programs/${id}/favorite`),
    ]) {
      expect(answer.status()).toBe(401);
    }
  });

  const page = await openPage(fan!.context, `/?q=${run}`);
  const button = star(page, run);
  await test.step("서버 오류", async () => {
    await page.route("**/favorite", (route) => route.fulfill({ status: 500, body: "" }));
    await button.press("Enter");
    const alert = page.getByRole("alert");
    await expect(alert).toHaveText("즐겨찾기를 바꾸지 못했습니다. 다시 시도해 주세요.");
    await expect(button).toHaveAttribute("aria-pressed", "false");
    await expect(button).toBeFocused();
    await expectNoHorizontalScroll(page);
    await page.unroute("**/favorite");
    await saved(page, "PUT", () => page.keyboard.press("Enter"));
    await expect(alert).toHaveCount(0);
    await saved(page, "DELETE", () => page.keyboard.press("Enter"));
  });
  await test.step("그사이 볼 수 없게 된 프로그램", async () => {
    await setVisibility(owner!.request, id, "private");
    await button.press("Enter");
    await expect(page.getByRole("alert")).toHaveText("볼 수 없는 프로그램입니다.");
    await expect(button).toHaveCount(0);
    await expect(
      page.getByRole("status").and(page.locator(":focus")),
    ).toHaveCount(1);
  });
  await test.step("상세를 보던 중이면 404 화면이 된다", async () => {
    await setVisibility(owner!.request, id, "members");
    await openDetail(page, id);
    await expect(heading(page, run)).toBeVisible();
    await setVisibility(owner!.request, id, "private");
    await page.getByRole("button", { name: "즐겨찾기", exact: true }).click();
    await expect(heading(page, "페이지를 찾을 수 없습니다")).toBeVisible();
  });
});

test("마지막 쪽의 하나를 끄고 목록을 새로 받으면 앞쪽으로 간다", async ({ browser }) => {
  test.slow();
  const [owner, fan] = await addMembers(browser, "member", "member");
  const run = unique("page");
  for (let number = 1; number <= 25; number++) {
    const id = await register(owner!.request, `${run} ${number}`);
    expect((await fan!.request.put(`/api/programs/${id}/favorite`)).status()).toBe(204);
  }
  const page = await openPage(fan!.context, "/my/favorites");
  await expect(status(page, "프로그램 25개")).toBeVisible();
  await expect(cards(page)).toHaveCount(24);
  await expect(cards(page).first()).toHaveText(`${run} 25`);
  const next = page.getByRole("link", { name: /다음/ });
  await tabTo(page, next);
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/my\/favorites\?page=2$/);
  await expect(cards(page)).toHaveText([`${run} 1`]);

  await saved(page, "DELETE", () => star(page, `${run} 1`).press("Enter"));
  await expect(status(page, "프로그램 24개")).toBeVisible();
  // 다른 창에 다녀온 것과 같다.
  await page.evaluate(() => document.dispatchEvent(new Event("visibilitychange", { bubbles: true })));
  await expect(page).toHaveURL(/\/my\/favorites$/);
  await expect(cards(page)).toHaveCount(24);
  await expect(status(page, "프로그램 24개")).toBeVisible();
  await expectNoHorizontalScroll(page);
});
