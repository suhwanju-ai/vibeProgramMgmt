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
 * 이슈 #29: 프로그램별 의견과 개선 요청, 답변. 화면과 실제 서버를 이어서 본다.
 * 권한 표 전체, 동시 변경, 1시간이 지난 뒤는 backend/tests/test_feedback.py가 본다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
const MISSING = "0198f000-0000-7000-8000-000000000000";
const SENT = "의견을 보냈습니다. 답변은 의견함의 '보낸 의견'에서 볼 수 있습니다.";
const HOSTILE = [
  "<script>window.hacked = 1</script>",
  '<img src="x" onerror="window.hacked = 1">',
  "[눌러](javascript:alert(1)) **굵게** &amp;",
  "https://example.com/a",
].join("\n");

interface Member {
  id: string;
  name: string;
  email: string;
  context: BrowserContext;
  request: APIRequestContext;
}
interface Item {
  id: string;
  body: string;
  status: string;
  reply: string | null;
  is_author: boolean;
  can_respond: boolean;
  can_delete: boolean;
}

let contexts: BrowserContext[] = [];
let problems: string[] = [];
let serial = 0;
const unique = (kind: string) => `fb-${kind}-${Date.now().toString(36)}${++serial}`;

test.beforeEach(() => {
  problems = [];
});
test.afterEach(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  contexts = [];
  expect(problems).toEqual([]);
});

const isNarrow = () => test.info().project.use.viewport!.width < 768;
const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const status = (page: Page, text: string) =>
  page.getByRole("status").filter({ hasText: new RegExp(`^${text}$`) });
const button = (scope: Page | Locator, name: string) =>
  scope.getByRole("button", { name, exact: true });
/** 의견함의 의견 */
const entries = (page: Page) =>
  page.getByRole("list", { name: "의견", exact: true }).getByRole("listitem");
/** 상세의 패널 */
const panel = (page: Page) => page.getByRole("region", { name: "의견과 개선 요청" });
const mine = (page: Page) => page.getByRole("region", { name: "내가 남긴 의견" });
const menu = (page: Page) => page.getByRole("navigation", { name: "주 메뉴" });
const inbox = (page: Page) => menu(page).getByRole("link", { name: /^의견함/ });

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

/** 새 회원이라 횟수 제한과 새 의견 수가 다른 시험과 섞이지 않는다. */
async function addMembers(browser: Browser, ...kinds: string[]): Promise<Member[]> {
  const people = kinds.map((kind) => {
    const name = unique(kind);
    return { email: `${name}@example.com`, name };
  });
  const response = await fetch(`${control}/__members`, {
    method: "POST",
    body: JSON.stringify(people),
  });
  expect(response.ok).toBe(true);
  const created = (await response.json()) as { id: string; token: string }[];
  return Promise.all(
    created.map(async ({ id, token }, index) => {
      const context = await openContext(browser, token);
      return { id, ...people[index]!, context, request: context.request };
    }),
  );
}

/** server.py가 만든 관리자. 관리자를 더 만들면 '마지막 관리자' 시험이 이 관리자를 정지시킨다. */
async function openAdmin(browser: Browser) {
  const context = await openContext(browser);
  const response = await context.request.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(response.ok()).toBe(true);
  return { context, request: context.request };
}

async function openPage(context: BrowserContext, path: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  page.on("dialog", (dialog) => {
    // 스크립트가 띄운 것만 문제다. 새로고침 확인은 시험이 만들지 않는다.
    problems.push(`${dialog.type()}: ${dialog.message()}`);
    void dialog.dismiss();
  });
  await page.goto(path);
  return page;
}

async function register(request: APIRequestContext, name: string, data: object = {}) {
  const response = await request.post("/api/programs", {
    data: {
      name,
      type: "local",
      summary: "의견 시험",
      status: "operating",
      visibility: "members",
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

async function setVisibility(request: APIRequestContext, id: string, visibility: string) {
  const current = await request.get(`/api/programs/${id}`);
  const { updated_at } = (await current.json()) as { updated_at: string };
  const response = await request.patch(`/api/programs/${id}`, {
    data: { visibility, expected_updated_at: updated_at },
  });
  expect(response.ok(), await response.text()).toBe(true);
}

const post = (request: APIRequestContext, program: string, body: string, kind = "opinion") =>
  request.post(`/api/programs/${program}/feedback`, { data: { kind, body } });

async function send(request: APIRequestContext, program: string, body: string, kind?: string) {
  const response = await post(request, program, body, kind);
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Item;
}

async function list(request: APIRequestContext, query = "") {
  const response = await request.get(`/api/feedback${query}`);
  expect(response.status(), await response.text()).toBe(200);
  return (await response.json()) as { items: Item[]; total: number };
}

async function tabTo(page: Page, target: Locator) {
  for (let count = 0; count < 80; count++) {
    if (await target.evaluate((element) => element === document.activeElement)) return;
    await page.keyboard.press("Tab");
  }
  throw new Error("Tab으로 닿지 않습니다.");
}

/** Tab으로 가서 Enter를 누른다. */
async function press(page: Page, target: Locator) {
  await tabTo(page, target);
  expect(await target.evaluate((element) => getComputedStyle(element).outlineStyle)).not.toBe(
    "none",
  );
  await page.keyboard.press("Enter");
}

/** 동작이 보낸 요청의 본문과 응답 상태 */
async function sentBy(page: Page, method: string, act: () => Promise<void>) {
  const answer = page.waitForResponse(
    (response) =>
      /\/feedback(\/[^/?]+)?$/.test(response.url()) && response.request().method() === method,
  );
  await act();
  const response = await answer;
  return { status: response.status(), body: response.request().postDataJSON() as unknown };
}

async function expectNoHorizontalScroll(page: Page) {
  const overflow = await page.evaluate(
    () => document.documentElement.scrollWidth - document.documentElement.clientWidth,
  );
  expect(overflow).toBeLessThanOrEqual(0);
}

async function expectPlainText(scope: Locator, text: string) {
  await expect(scope.locator("bdi").filter({ hasText: "window.hacked" }).first()).toHaveText(text, {
    useInnerText: true,
  });
  await expect(scope.locator("script, img, strong, a[href^='javascript'], a[href^='https']")).toHaveCount(0);
  expect(await scope.page().evaluate(() => "hacked" in window)).toBe(false);
}

test("키보드만으로 의견을 쓰고, 확인하고, 답하고, 지운다", async ({ browser }) => {
  test.slow();
  const [owner, author] = await addMembers(browser, "owner", "author");
  const name = unique("키보드");
  const id = await register(owner!.request, name);
  const page = await openPage(author!.context, `/programs/${id}`);
  const toggle = button(page, "의견 남기기");
  const form = page.getByRole("form", { name: "의견 남기기" });

  await test.step("쓰기", async () => {
    await press(page, toggle);
    await expect(toggle).toHaveAttribute("aria-expanded", "true");
    const first = form.getByRole("radio", { name: "의견", exact: true });
    await expect(first).toBeFocused();
    await expect(form.getByRole("radio", { checked: true })).toHaveCount(0);

    await press(page, button(form, "보내기"));
    await expect(first).toBeFocused();
    await expect(form.getByText("의견과 개선 요청 중 하나를 골라 주세요.")).toBeVisible();
    await expect(form.getByText("내용을 입력해 주세요.")).toBeVisible();

    await page.keyboard.press("ArrowDown");
    await expect(form.getByRole("radio", { name: "개선 요청" })).toBeChecked();
    await page.keyboard.press("Tab");
    await expect(form.getByRole("textbox", { name: "내용" })).toBeFocused();
    await page.keyboard.type("폴더 이름을");
    await page.keyboard.press("Enter");
    await page.keyboard.type("고르고 싶습니다.");
    await expect(form.getByText("16 / 2,000자")).toBeVisible();
    await expectNoHorizontalScroll(page);
    const { status: code, body } = await sentBy(page, "POST", () =>
      press(page, button(form, "보내기")),
    );
    expect(code).toBe(201);
    expect(body).toEqual({ kind: "improvement", body: "폴더 이름을\n고르고 싶습니다." });
    await expect(status(page, SENT)).toBeFocused();
    await expect(form).toHaveCount(0);
    await expect(mine(page).getByRole("listitem")).toHaveCount(1);
    await expect(mine(page).getByRole("listitem")).toContainText("개선 요청접수");
    await expect(mine(page).getByText("폴더 이름을")).toHaveText("폴더 이름을\n고르고 싶습니다.", {
      useInnerText: true,
    });
    await expectNoHorizontalScroll(page);
  });

  const ownerPage = await openPage(owner!.context, "/");
  const entry = entries(ownerPage);
  const respond = button(ownerPage, `${name}, ${author!.name}의 의견, 답변과 상태`);
  const reply = entry.getByRole("textbox", { name: "답변" });
  const select = entry.getByRole("combobox", { name: "상태" });
  const save = async () => {
    const answer = await sentBy(ownerPage, "PATCH", () => press(ownerPage, button(entry, "저장")));
    expect(answer.status).toBe(200);
    await expect(status(ownerPage, "저장했습니다.")).toBeVisible();
    await expect(respond).toBeFocused();
    return answer.body;
  };

  await test.step("메뉴의 새 의견 수로 의견함을 연다", async () => {
    await expect(inbox(ownerPage)).toHaveAccessibleName("의견함, 새 의견 1건");
    await press(ownerPage, inbox(ownerPage));
    await expect(heading(ownerPage, "의견함")).toBeFocused();
    await expect(status(ownerPage, "의견 1건")).toBeVisible();
    await expect(entry).toContainText(author!.name);
    await expect(entry).not.toContainText(author!.email);
    await expect(button(entry, `${name}, ${author!.name}의 의견, 삭제`)).toHaveCount(0);
    const box = (await respond.boundingBox())!;
    expect(box.height).toBeGreaterThanOrEqual(44);
    await expectNoHorizontalScroll(ownerPage);
  });

  await test.step("상태만 바꾼다", async () => {
    await press(ownerPage, respond);
    await expect(select).toBeFocused();
    await expectNoHorizontalScroll(ownerPage);
    await ownerPage.keyboard.press("ArrowDown");
    await expect(select).toHaveValue("in_progress");
    expect(await save()).toEqual({ status: "in_progress" });
    await expect(entry).toContainText("검토 중");
    await expect(inbox(ownerPage)).toHaveAccessibleName("의견함");
  });

  await test.step("답변만 쓰고, 고치고, 지운다", async () => {
    await press(ownerPage, respond);
    await tabTo(ownerPage, reply);
    await ownerPage.keyboard.type("넣겠습니다.");
    expect(await save()).toEqual({ reply: "넣겠습니다." });
    await expect(entry).toContainText("검토 중");
    await expect(entry.getByText("넣겠습니다.", { exact: true })).toBeVisible();

    await press(ownerPage, respond);
    await tabTo(ownerPage, reply);
    await ownerPage.keyboard.press("Control+A");
    await ownerPage.keyboard.type("1.3.0에 넣었습니다.");
    expect(await save()).toEqual({ reply: "1.3.0에 넣었습니다." });
    await expect(entry.getByText("넣겠습니다.", { exact: true })).toHaveCount(0);

    await press(ownerPage, respond);
    await tabTo(ownerPage, reply);
    await ownerPage.keyboard.press("Control+A");
    await ownerPage.keyboard.press("Delete");
    expect(await save()).toEqual({ reply: null });
    await expect(entry.getByText("답변", { exact: true })).toHaveCount(0);
    await expect(entry).toContainText("검토 중");

    await press(ownerPage, respond);
    await ownerPage.keyboard.press("ArrowDown");
    await tabTo(ownerPage, reply);
    await ownerPage.keyboard.type("반영했습니다.");
    expect(await save()).toEqual({ status: "done", reply: "반영했습니다." });
  });

  await test.step("작성자가 확인하고 지운다", async () => {
    await press(page, inbox(page));
    await expect(heading(page, "의견함")).toBeFocused();
    await press(page, page.getByRole("link", { name: "보낸 의견", exact: true }));
    await expect(page).toHaveURL(/\/my\/feedback\?box=sent$/);
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page)).toContainText("반영함");
    await expect(entries(page).getByText("반영했습니다.", { exact: true })).toBeVisible();
    await expect(page.getByRole("button", { name: /답변과 상태$/ })).toHaveCount(0);
    await expectNoHorizontalScroll(page);

    const remove = button(page, `${name}, 내 의견, 삭제`);
    const dialog = page.getByRole("dialog", { name: "이 의견을 삭제할까요?" });
    await press(page, remove);
    await expect(button(dialog, "취소")).toBeFocused();
    await expect(dialog).toContainText("답변도 함께 지워집니다. 되돌릴 수 없습니다.");
    await expectNoHorizontalScroll(page);
    await page.keyboard.press("Escape");
    await expect(remove).toBeFocused();
    await press(page, remove);
    const { status: code } = await sentBy(page, "DELETE", () =>
      press(page, button(dialog, "의견 삭제")),
    );
    expect(code).toBe(204);
    await expect(status(page, "의견을 삭제했습니다.")).toBeFocused();
    await expect(status(page, "아직 보낸 의견이 없습니다.")).toBeVisible();
    expect((await list(owner!.request)).total).toBe(0);
  });
});

test("작성자, 소유자, 관리자만 의견을 보고 그 밖의 회원에게는 흔적도 없다", async ({ browser }) => {
  const [owner, author, other] = await addMembers(browser, "owner", "author", "other");
  const admin = await openAdmin(browser);
  const visitor = await openContext(browser);
  const name = unique("권한");
  const id = await register(owner!.request, name, { visibility: "public" });
  const body = `${name} 비밀 의견`;
  const feedback = await send(author!.request, id, body);
  const answered = await owner!.request.patch(`/api/feedback/${feedback.id}`, {
    data: { reply: `${name} 비밀 답변` },
  });
  expect(answered.status()).toBe(200);

  await test.step("방문자", async () => {
    const page = await openPage(visitor, `/programs/${id}`);
    await expect(panel(page)).toContainText("로그인하면 의견이나 개선 요청을 남길 수 있습니다.");
    await expect(page.getByText(/비밀 (의견|답변)|받은 의견/)).toHaveCount(0);
    await panel(page).getByRole("link", { name: "로그인", exact: true }).click();
    await expect(heading(page, "로그인")).toBeVisible();
    await page.getByLabel("이메일").fill("e2e-list-other@example.com");
    await page.getByRole("textbox", { name: "비밀번호" }).fill(process.env.E2E_PASSWORD!);
    await page.getByRole("button", { name: "로그인", exact: true }).click();
    await expect(page).toHaveURL(new RegExp(`/programs/${id}$`));
    await expect(button(panel(page), "의견 남기기")).toBeVisible();

    const nobody = await openContext(browser);
    const path = `/api/feedback/${feedback.id}`;
    for (const answer of [
      await post(nobody.request, id, "글"),
      await nobody.request.get("/api/feedback"),
      await nobody.request.patch(path, { data: { status: "done" } }),
      await nobody.request.delete(path),
    ]) {
      expect(answer.status()).toBe(401);
    }
    await page.context().clearCookies();
    await page.goto("/my/feedback");
    await expect(heading(page, "로그인")).toBeVisible();
  });

  await test.step("그 밖의 회원", async () => {
    const page = await openPage(other!.context, `/programs/${id}`);
    await expect(button(panel(page), "의견 남기기")).toBeVisible();
    await expect(page.getByText(/비밀 (의견|답변)|받은 의견|의견 \d+건/)).toHaveCount(0);
    await expect(mine(page)).toHaveCount(0);
    for (const query of ["", "?box=sent", "?box=all", `?program_id=${id}`]) {
      await page.goto(`/my/feedback${query}`);
      await expect(
        page.getByRole("status").filter({ hasText: /없습니다\.$/ }),
      ).toBeVisible();
      await expect(entries(page)).toHaveCount(0);
      await expect(page.getByText(/비밀 (의견|답변)/)).toHaveCount(0);
      await expect(page.getByRole("link", { name: "전체", exact: true })).toHaveCount(0);
    }
    for (const query of ["", "?box=sent", `?program_id=${id}`]) {
      expect(await list(other!.request, query)).toMatchObject({ items: [], total: 0 });
    }
    expect((await other!.request.get("/api/feedback?box=all")).status()).toBe(403);
    const change = { data: { status: "done" } };
    for (const target of [feedback.id, MISSING]) {
      expect((await other!.request.patch(`/api/feedback/${target}`, change)).status()).toBe(404);
      expect((await other!.request.delete(`/api/feedback/${target}`)).status()).toBe(404);
    }
  });

  await test.step("작성자", async () => {
    const page = await openPage(author!.context, `/programs/${id}`);
    await expect(mine(page).getByText(body)).toBeVisible();
    await expect(mine(page).getByText(`${name} 비밀 답변`)).toBeVisible();
    await expect(page.getByText(/받은 의견/)).toHaveCount(0);
    for (const data of [{ status: "done" }, { reply: "바꿈" }, { reply: null }]) {
      const answer = await author!.request.patch(`/api/feedback/${feedback.id}`, { data });
      expect(answer.status()).toBe(403);
    }
    const { items } = await list(author!.request, "?box=sent");
    expect(items).toMatchObject([
      { status: "open", reply: `${name} 비밀 답변`, can_respond: false, can_delete: true },
    ]);
  });

  await test.step("소유자", async () => {
    const page = await openPage(owner!.context, `/programs/${id}`);
    await expect(panel(page)).toContainText("받은 의견 1건");
    await expect(button(page, "의견 남기기")).toHaveCount(0);
    await expect(page.getByText(/비밀 (의견|답변)/)).toHaveCount(0);
    await panel(page).getByRole("link", { name: "의견함에서 보기" }).click();
    await expect(page).toHaveURL(new RegExp(`/my/feedback\\?program_id=${id}$`));
    await expect(entries(page)).toHaveCount(1);
    await expect(entries(page).getByText(body)).toBeVisible();
    await expect(page.getByRole("button", { name: /, 삭제$/ })).toHaveCount(0);
    expect((await owner!.request.delete(`/api/feedback/${feedback.id}`)).status()).toBe(403);
  });

  await test.step("관리자", async () => {
    const page = await openPage(admin.context, `/programs/${id}`);
    await expect(panel(page)).toContainText("받은 의견 1건");
    await panel(page).getByRole("link", { name: "의견함에서 보기" }).click();
    await expect(page).toHaveURL(new RegExp(`/my/feedback\\?box=all&program_id=${id}$`));
    await expect(entries(page).getByText(body)).toBeVisible();
    await expect(page.getByText(author!.email)).toHaveCount(0);
    if (isNarrow()) {
      // 탭이 다섯이어도 이름이 한 줄이다.
      const tabs = menu(page).locator("ul").first().locator(":scope > li");
      await expect(tabs).toHaveCount(5);
      const heights = await tabs.evaluateAll((items) =>
        items.map((item) => {
          const range = document.createRange();
          const label = [...item.firstElementChild!.childNodes].find(
            ({ nodeType }) => nodeType === Node.TEXT_NODE,
          )!;
          range.selectNodeContents(label);
          return range.getClientRects().length;
        }),
      );
      expect(heights).toEqual([1, 1, 1, 1, 1]);
    }
    await expectNoHorizontalScroll(page);

    const entry = entries(page);
    await button(entry, `${name}, ${author!.name}의 의견, 답변과 상태`).click();
    await entry.getByRole("combobox", { name: "상태" }).selectOption({ label: "반영하지 않음" });
    const changed = await sentBy(page, "PATCH", () => button(entry, "저장").click());
    expect(changed).toEqual({ status: 200, body: { status: "declined" } });
    await expect(entry).toContainText("반영하지 않음");
    await expect(entry.getByText(`${name} 비밀 답변`)).toBeVisible();

    await button(entry, `${name}, ${author!.name}의 의견, 삭제`).click();
    const dialog = page.getByRole("dialog", { name: "이 의견을 삭제할까요?" });
    await expect(dialog).toContainText("작성자에게 알림이 가지 않습니다.");
    await button(dialog, "의견 삭제").click();
    await expect(status(page, "의견을 삭제했습니다.")).toBeFocused();
    expect((await list(author!.request, "?box=sent")).total).toBe(0);
  });
});

test("볼 수 없게 되면 작성자에게서 말없이 빠지고 되돌리면 돌아온다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const admin = await openAdmin(browser);
  const name = unique("숨김");
  const id = await register(owner!.request, name);
  const feedback = await send(author!.request, id, "숨길 의견");
  const page = await openPage(author!.context, "/my/feedback?box=sent");

  const expectSeen = async (seen: boolean) => {
    for (const query of ["", `&program_id=${id}`]) {
      await page.goto(`/my/feedback?box=sent${query}`);
      const empty = query ? "조건에 맞는 의견이 없습니다." : "아직 보낸 의견이 없습니다.";
      await expect(status(page, seen ? "의견 1건" : empty)).toBeVisible();
      await expect(page.getByText(name)).toHaveCount(seen ? (query ? 2 : 1) : 0);
      expect((await list(author!.request, `?box=sent${query}`)).total).toBe(seen ? 1 : 0);
    }
    if (seen) return;
    // 숨은 것과 없는 것의 응답이 같다.
    const answers = [];
    for (const [program, target] of [
      [id, feedback.id],
      [MISSING, MISSING],
    ] as const) {
      const responses = [
        await post(author!.request, program, "글"),
        await author!.request.patch(`/api/feedback/${target}`, { data: { status: "done" } }),
        await author!.request.delete(`/api/feedback/${target}`),
      ];
      answers.push(
        await Promise.all(
          responses.map(async (response) => {
            const { error } = (await response.json()) as { error: object };
            return [response.status(), { ...error, request_id: "" }];
          }),
        ),
      );
    }
    expect(answers[0]!.map(([code]) => code)).toEqual([404, 404, 404]);
    expect(answers[0]).toEqual(answers[1]);
  };
  const setOwner = async (value: string) => {
    const response = await admin.request.patch(`/api/admin/users/${owner!.id}`, {
      data: { status: value },
    });
    expect(response.ok(), await response.text()).toBe(true);
  };

  await expectSeen(true);
  await setVisibility(owner!.request, id, "private");
  await expectSeen(false);
  expect((await list(owner!.request)).total).toBe(1);
  await setVisibility(owner!.request, id, "members");
  await expectSeen(true);
  await setOwner("suspended");
  await expectSeen(false);
  expect((await list(admin.request, `?box=all&program_id=${id}`)).total).toBe(1);
  await setOwner("active");
  await expectSeen(true);
});

test("의견과 답변의 HTML과 스크립트를 글자 그대로 보여 준다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const id = await register(owner!.request, unique("글자"));
  const page = await openPage(author!.context, `/programs/${id}`);
  await button(page, "의견 남기기").click();
  await page.getByRole("radio", { name: "의견", exact: true }).check();
  await page.getByRole("textbox", { name: "내용" }).fill(HOSTILE);
  await button(page, "보내기").click();
  await expect(status(page, SENT)).toBeVisible();
  await expectPlainText(mine(page), HOSTILE);

  const ownerPage = await openPage(owner!.context, "/my/feedback");
  await expectPlainText(entries(ownerPage), HOSTILE);
  await ownerPage.getByRole("button", { name: /답변과 상태$/ }).click();
  await entries(ownerPage).getByRole("textbox", { name: "답변" }).fill(HOSTILE);
  await button(entries(ownerPage), "저장").click();
  await expect(status(ownerPage, "저장했습니다.")).toBeVisible();

  await page.goto("/my/feedback?box=sent");
  for (const target of [entries(ownerPage), entries(page)]) {
    const texts = target.locator("bdi").filter({ hasText: "window.hacked" });
    await expect(texts).toHaveText([HOSTILE, HOSTILE], { useInnerText: true });
    await expectPlainText(target, HOSTILE);
  }
  await page.getByRole("button", { name: /, 삭제$/ }).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText("<script>window.hacked = 1</script>");
  await expect(dialog.locator("script, img")).toHaveCount(0);
});

test("길이와 횟수 제한", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const name = `${unique("긴")} `.padEnd(100, "W");
  const id = await register(owner!.request, name);
  const page = await openPage(author!.context, `/programs/${id}`);
  const form = page.getByRole("form", { name: "의견 남기기" });
  const text = form.getByRole("textbox", { name: "내용" });
  const tooLong = form.getByText("2,000자까지 입력할 수 있습니다.");
  const posted: string[] = [];
  page.on("request", (request) => {
    if (request.method() === "POST" && request.url().endsWith("/feedback")) {
      posted.push(request.url());
    }
  });
  await button(page, "의견 남기기").click();
  await form.getByRole("radio", { name: "의견", exact: true }).check();

  await test.step("화면은 빈 글과 2,001자를 보내지 않는다", async () => {
    await text.fill(" \n ");
    await button(form, "보내기").click();
    await expect(form.getByText("내용을 입력해 주세요.")).toBeVisible();
    await text.fill("가".repeat(2001));
    await expect(form.getByText("2,001 / 2,000자")).toBeVisible();
    await button(form, "보내기").click();
    await expect(tooLong).toBeVisible();
    await expect(text).toBeFocused();
    expect(posted).toEqual([]);
  });

  await test.step("2,000자는 보내고 접어서 보여 준다", async () => {
    await text.fill("W".repeat(2000));
    await button(form, "보내기").click();
    await expect(status(page, SENT)).toBeVisible();
    await expect(mine(page).getByText(/^W+…$/)).toHaveText(`${"W".repeat(300)}…`);
    await expectNoHorizontalScroll(page);
    const more = mine(page).getByRole("button", { name: /더 보기$/ });
    await more.press("Enter");
    await expect(mine(page).getByText(/^W{2000}$/)).toBeVisible();
    await expectNoHorizontalScroll(page);
  });

  await test.step("서버도 거절한다", async () => {
    for (const body of ["", " \n\u200b", "가".repeat(2001)]) {
      expect((await post(author!.request, id, body)).status()).toBe(422);
    }
    const [item] = (await list(owner!.request)).items;
    const long = { data: { reply: "가".repeat(2001) } };
    expect((await owner!.request.patch(`/api/feedback/${item!.id}`, long)).status()).toBe(422);
  });

  await test.step("답변도 2,000자까지다", async () => {
    const ownerPage = await openPage(owner!.context, "/my/feedback");
    const entry = entries(ownerPage);
    await ownerPage.getByRole("button", { name: /답변과 상태$/ }).click();
    const reply = entry.getByRole("textbox", { name: "답변" });
    await reply.fill("나".repeat(2001));
    await button(entry, "저장").click();
    await expect(entry.getByText("2,000자까지 입력할 수 있습니다.")).toBeVisible();
    await expect(reply).toBeFocused();
    expect((await list(owner!.request)).items[0]!.reply).toBeNull();
    await reply.fill("나".repeat(2000));
    await button(entry, "저장").click();
    await expect(status(ownerPage, "저장했습니다.")).toBeVisible();
    expect((await list(owner!.request)).items[0]!.reply).toBe("나".repeat(2000));
    await expectNoHorizontalScroll(ownerPage);
  });

  await test.step("1시간에 10건을 넘으면 입력을 남기고 알린다", async () => {
    for (let count = 2; count <= 10; count++) await send(author!.request, id, `의견 ${count}`);
    await button(page, "의견 남기기").click();
    await form.getByRole("radio", { name: "의견", exact: true }).check();
    await text.fill("열한 번째");
    const answer = await sentBy(page, "POST", () => button(form, "보내기").click());
    expect(answer.status).toBe(429);
    const alert = form.getByRole("alert");
    await expect(alert).toContainText("요청이 많습니다.");
    await expect(alert).toContainText(/\d{1,2}:\d{2} 이후 다시 시도할 수 있습니다\./);
    await expect(text).toHaveValue("열한 번째");
    expect((await list(owner!.request)).total).toBe(10);
    await expectNoHorizontalScroll(page);
  });
});

test("접수만 볼 때 처리하면 알림으로 가고 새 의견 수가 준다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const id = await register(owner!.request, unique("거르기"));
  await send(author!.request, id, "먼저 쓴 의견");
  await send(author!.request, id, "나중 쓴 요청", "improvement");
  const page = await openPage(owner!.context, "/my/feedback");
  await expect(inbox(page)).toHaveAccessibleName("의견함, 새 의견 2건");
  await expect(entries(page)).toHaveText([/나중 쓴 요청/, /먼저 쓴 의견/]);

  await page.getByLabel("종류", { exact: true }).selectOption({ label: "개선 요청" });
  await expect(status(page, "의견 1건")).toBeVisible();
  await page.getByLabel("종류", { exact: true }).selectOption({ label: "모든 종류" });
  await page.getByLabel("상태", { exact: true }).selectOption({ label: "접수" });
  await expect(page).toHaveURL(/\/my\/feedback\?status=open$/);
  await expect(status(page, "의견 2건")).toBeVisible();

  const first = entries(page).filter({ hasText: "나중 쓴 요청" });
  await first.getByRole("button", { name: /답변과 상태$/ }).click();
  await first.getByRole("textbox", { name: "답변" }).fill("쓰던 답변");

  await test.step("저장하지 않고 떠나려 하면 묻는다", async () => {
    await page.getByRole("link", { name: "보낸 의견", exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "저장하지 않고 나갈까요?" });
    await expect(button(dialog, "계속 작성")).toBeFocused();
    await page.keyboard.press("Enter");
    await expect(first.getByRole("textbox", { name: "답변" })).toHaveValue("쓰던 답변");
    await expect(page).toHaveURL(/\/my\/feedback\?status=open$/);
  });

  await first.getByRole("combobox", { name: "상태" }).selectOption({ label: "검토 중" });
  await button(first, "저장").click();
  await expect(status(page, "저장했습니다.")).toBeFocused();
  await expect(entries(page)).toHaveText([/먼저 쓴 의견/]);
  await expect(inbox(page)).toHaveAccessibleName("의견함, 새 의견 1건");

  await test.step("그사이 지워진 의견", async () => {
    await entries(page).getByRole("button", { name: /답변과 상태$/ }).click();
    const { items } = await list(author!.request, "?box=sent&status=open");
    expect((await author!.request.delete(`/api/feedback/${items[0]!.id}`)).status()).toBe(204);
    await entries(page).getByRole("combobox", { name: "상태" }).selectOption({ label: "반영함" });
    await button(entries(page), "저장").click();
    await expect(status(page, "삭제되었거나 볼 수 없는 의견입니다.")).toBeFocused();
    await expect(status(page, "조건에 맞는 의견이 없습니다.")).toBeVisible();
    await expect(inbox(page)).toHaveAccessibleName("의견함");
  });
});

test("답을 잃어도 이미 보낸 의견을 두 번 남기지 않는다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const id = await register(owner!.request, unique("끊김"));
  const page = await openPage(author!.context, `/programs/${id}`);
  const form = page.getByRole("form", { name: "의견 남기기" });
  await button(page, "의견 남기기").click();
  await form.getByRole("radio", { name: "의견", exact: true }).check();
  await form.getByRole("textbox", { name: "내용" }).fill("한 번만");

  // 서버에 닿지 않으면 입력이 남는다.
  await page.route("**/api/programs/*/feedback", (route) => route.abort());
  await button(form, "보내기").click();
  await expect(form.getByRole("alert")).toBeVisible();
  await expect(form.getByRole("textbox", { name: "내용" })).toHaveValue("한 번만");
  expect((await list(author!.request, "?box=sent")).total).toBe(0);
  await page.unroute("**/api/programs/*/feedback");

  // 서버는 저장했지만 답이 오지 않는다.
  await page.route("**/api/programs/*/feedback", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(form, "보내기").click();
  await expect(status(page, SENT)).toBeVisible();
  await expect(mine(page).getByRole("listitem")).toHaveCount(1);
  expect((await list(author!.request, "?box=sent")).total).toBe(1);
});

test("답을 잃은 저장을 처음 값으로 되돌리면 서버에서도 되돌아간다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const id = await register(owner!.request, unique("되돌리기"));
  await send(author!.request, id, "되돌릴 의견");
  const page = await openPage(owner!.context, "/my/feedback");
  const entry = entries(page);
  await entry.getByRole("button", { name: /답변과 상태$/ }).click();
  await entry.getByRole("combobox", { name: "상태" }).selectOption({ label: "반영함" });
  await entry.getByRole("textbox", { name: "답변" }).fill("잘못 쓴 답변");

  // 서버는 저장했지만 답이 오지 않는다.
  await page.route("**/api/feedback/*", async (route) => {
    await route.fetch();
    await route.abort();
  });
  await button(entry, "저장").click();
  await expect(entry.getByRole("alert")).toBeVisible();
  const saved = await list(author!.request, "?box=sent");
  expect(saved.items[0]).toMatchObject({ status: "done", reply: "잘못 쓴 답변" });
  await page.unroute("**/api/feedback/*");

  await entry.getByRole("combobox", { name: "상태" }).selectOption({ label: "접수" });
  await entry.getByRole("textbox", { name: "답변" }).fill("");
  const { status: code, body } = await sentBy(page, "PATCH", () => button(entry, "저장").click());
  expect([code, body]).toEqual([200, { status: "open", reply: null }]);
  await expect(status(page, "저장했습니다.")).toBeVisible();
  const reverted = await list(author!.request, "?box=sent");
  expect(reverted.items[0]).toMatchObject({ status: "open", reply: null });
});

test("프로그램을 지우면 의견도 지워진다고 알리고 지운다", async ({ browser }) => {
  const [owner, author] = await addMembers(browser, "owner", "author");
  const admin = await openAdmin(browser);
  const name = unique("삭제");
  const id = await register(owner!.request, name);
  const second = await register(owner!.request, `${name} 둘`);
  const feedback = await send(author!.request, id, "함께 지워질 의견");
  await send(author!.request, second, "함께 지워질 의견");
  const answered = await owner!.request.patch(`/api/feedback/${feedback.id}`, {
    data: { reply: "답변" },
  });
  expect(answered.status()).toBe(200);
  const loss = "받은 의견과 답변도 모두 지워집니다. 되돌릴 수 없습니다.";

  const page = await openPage(owner!.context, `/programs/${id}`);
  await press(page, button(page, "삭제"));
  const dialog = page.getByRole("dialog", { name: `${name} 프로그램을 삭제할까요?` });
  await expect(dialog).toContainText(loss);
  await expectNoHorizontalScroll(page);
  await press(page, button(dialog, "프로그램 삭제"));
  await expect(status(page, `${name} 프로그램을 삭제했습니다.`)).toBeVisible();

  const adminPage = await openPage(admin.context, `/admin/programs?owner_id=${owner!.id}`);
  await adminPage.getByRole("button", { name: /삭제/ }).click();
  const adminDialog = adminPage.getByRole("dialog", { name: `${name} 둘 프로그램을 삭제할까요?` });
  await expect(adminDialog).toContainText(loss);
  await button(adminDialog, "프로그램 삭제").click();
  await expect(adminDialog).toHaveCount(0);

  expect((await list(author!.request, "?box=sent")).total).toBe(0);
  expect((await list(owner!.request)).total).toBe(0);
  expect((await admin.request.delete(`/api/feedback/${feedback.id}`)).status()).toBe(404);
});
