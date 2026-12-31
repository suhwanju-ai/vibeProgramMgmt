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
 * 이슈 #22 검증. Vitest가 가짜 응답으로 본 경우와 정지의 영향을 실제 서버와 DB로 확인한다.
 * 관리자는 파일에서 한 번만 로그인하고, 다른 회원은 server.py가 세션까지 만들어 준다.
 */

const headers = { Origin: process.env.E2E_ORIGIN! };
const control = `http://127.0.0.1:${process.env.E2E_GITHUB_PORT}`;
const SUSPENDED = "정지된 회원 · 관리자만 볼 수 있음";
const NOT_FOUND = "페이지를 찾을 수 없습니다";
const CONNECTION = "서버에 연결하지 못했습니다.";
const visibilities = ["public", "members", "private"] as const;
const PNG = Buffer.from(
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNkYPhfDwAChwGA60e6kgAAAABJRU5ErkJggg==",
  "base64",
);
const ZIP = Buffer.concat([Buffer.from("PK\x03\x04", "latin1"), Buffer.alloc(100)]);

type Row = Record<string, string | null>;
interface NewMember {
  email: string;
  name: string;
  role?: "member" | "admin";
  status?: "pending" | "active" | "suspended";
}
interface Member extends NewMember {
  id: string;
  token: string;
}
interface Program {
  id: string;
  name: string;
}

let admin: APIRequestContext;
let adminId: string;
let contexts: BrowserContext[] = [];
let problems: string[] = [];

let serial = 0;
/** 다른 시험과 겹치지 않는 말. 이메일에 쓰므로 소문자다. */
const unique = (kind: string) => `chk-${kind}-${Date.now().toString(36)}${++serial}`;

const heading = (page: Page, name: string) =>
  page.getByRole("heading", { level: 1, name, exact: true });
const button = (page: Page | Locator, name: string) =>
  page.getByRole("button", { name, exact: true });
const status = (page: Page, text: string) => page.getByRole("status").filter({ hasText: text });
const rowOf = (page: Page, text: string) =>
  page.getByRole("table").getByRole("row").filter({ hasText: text });
const subject = ({ name, email }: NewMember) => `${name}(${email})`;

async function addMembers(members: NewMember[]): Promise<Member[]> {
  const response = await fetch(`${control}/__members`, {
    method: "POST",
    body: JSON.stringify(members),
  });
  expect(response.ok).toBe(true);
  const created = (await response.json()) as { id: string; token: string }[];
  return members.map((member, index) => ({ ...member, ...created[index]! }));
}
const addMember = async (kind: string, values: Partial<NewMember> = {}) => {
  const run = unique(kind);
  return (await addMembers([{ email: `${run}@example.com`, name: run, ...values }]))[0]!;
};

async function setMail(host: string | null) {
  const response = await fetch(`${control}/__mail`, {
    method: "POST",
    body: JSON.stringify({ host }),
  });
  expect(response.ok).toBe(true);
}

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

async function openPage(context: BrowserContext, path?: string): Promise<Page> {
  const page = await context.newPage();
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("console", (message) => {
    if (message.text().includes("Content Security Policy")) problems.push(message.text());
  });
  if (path) await page.goto(path);
  return page;
}

async function openAdmin(browser: Browser, path: string): Promise<Page> {
  const { cookies } = await admin.storageState();
  return openPage(await openContext(browser, cookies[0]!.value), path);
}

async function register(
  request: APIRequestContext,
  data: Record<string, unknown>,
): Promise<Program> {
  const response = await request.post("/api/programs", {
    headers,
    data: {
      type: "local",
      summary: "관리 확인",
      status: "operating",
      visibility: "public",
      ...data,
    },
  });
  expect(response.status(), await response.text()).toBe(201);
  return (await response.json()) as Program;
}

async function upload(request: APIRequestContext, id: string, kind: string, content: Buffer) {
  const filename = kind === "installer" ? "a.zip" : "a.png";
  const response = await request.post(
    `/api/programs/${id}/files?${new URLSearchParams({ kind, filename })}`,
    { headers: { ...headers, "Content-Type": "application/octet-stream" }, data: content },
  );
  expect(response.status(), await response.text()).toBe(201);
  return ((await response.json()) as { id: string }).id;
}

const readRows = async () =>
  (await (await fetch(`${control}/__rows`)).json()) as Record<string, Row[]>;
const plainId = (id: string | null) => (id ?? "").replaceAll("-", "");
async function programRow(id: string) {
  const { programs } = await readRows();
  return programs!.find((row) => plainId(row.id!) === plainId(id));
}

async function statusOf(member: Member): Promise<string> {
  const query = new URLSearchParams({ q: member.email.slice(0, 100), size: "100" });
  const { items } = (await (await admin.get(`/api/admin/users?${query}`)).json()) as {
    items: Member[];
  };
  return items.find(({ id }) => id === member.id)!.status!;
}
const setStatus = async (member: Member, value: string) =>
  expect(
    (await admin.patch(`/api/admin/users/${member.id}`, { data: { status: value } })).ok(),
  ).toBe(true);

/** 서버는 처리했지만 응답이 오지 않는다. 처리가 끝난 횟수를 센다. */
async function loseResponse(page: Page, path: string, method: string) {
  const lost: number[] = [];
  await page.route(`**${path}`, async (route) => {
    if (route.request().method() !== method) return route.fallback();
    lost.push((await route.fetch()).status());
    await route.abort("connectionreset");
  });
  return lost;
}

test.beforeAll(async ({ playwright }, { project }) => {
  admin = await playwright.request.newContext({
    baseURL: project.use.baseURL,
    extraHTTPHeaders: headers,
    storageState: { cookies: [], origins: [] },
  });
  const login = await admin.post("/api/auth/login", {
    data: { email: process.env.E2E_ADMIN_EMAIL!, password: process.env.E2E_PASSWORD! },
  });
  expect(login.ok()).toBe(true);
  adminId = ((await login.json()) as { id: string }).id;
});
test.afterAll(() => admin.dispose());
test.beforeEach(() => {
  contexts = [];
  problems = [];
});
test.afterEach(async () => {
  await Promise.all(contexts.map((context) => context.close()));
  expect(problems).toEqual([]);
});

test("응답의 필드가 계약, 화면의 타입과 같다", async ({ browser }) => {
  const owner = await addMember("shape");
  const { request } = await openContext(browser, owner.token);
  const { id } = await register(request, { name: owner.name });

  const users = (await (await admin.get(`/api/admin/users?q=${owner.email}`)).json()) as {
    items: object[];
  };
  expect(Object.keys(users).sort()).toEqual(["items", "page", "size", "total"]);
  expect(users.items).toHaveLength(1);
  expect(Object.keys(users.items[0]!).sort()).toEqual(
    ["created_at", "email", "id", "name", "role", "status"].sort(),
  );

  const list = (await (await admin.get(`/api/programs?owner_id=${owner.id}`)).json()) as {
    items: { owner: object }[];
  };
  expect(list.items).toHaveLength(1);
  expect(Object.keys(list.items[0]!).sort()).toEqual(
    [
      ...["id", "name", "type", "summary", "status", "visibility", "owner", "category"],
      ...["tags", "icon_id", "can_edit", "updated_at", "is_favorite", "stats", "alerts"],
    ].sort(),
  );
  expect(list.items[0]!.owner).toEqual({ name: owner.name, suspended: false });
  const detail = (await (await admin.get(`/api/programs/${id}`)).json()) as object;
  expect(detail).toMatchObject({
    owner: { name: owner.name, suspended: false },
    is_owner: false,
    can_edit: true,
  });

  const link = await admin.post(`/api/admin/users/${owner.id}/reset-link`);
  expect(link.status()).toBe(201);
  expect(Object.keys((await link.json()) as object).sort()).toEqual(["expires_at", "url"]);
});

test("정지하면 모든 기기의 로그인과 프로그램, 파일이 막히고 풀면 돌아온다", async ({ browser }) => {
  test.slow();
  const owner = await addMember("suspend");
  const other = await addMember("viewer");
  const phone = await openContext(browser, owner.token);
  const programs: Record<string, Program & { file: string }> = {};
  for (const visibility of visibilities) {
    const program = await register(phone.request, {
      name: `${owner.name} ${visibility}`,
      visibility,
    });
    const file = await upload(phone.request, program.id, "icon", PNG);
    programs[visibility] = { ...program, file };
  }

  const viewers = {
    visitor: (await openContext(browser)).request,
    other: (await openContext(browser, other.token)).request,
    owner: phone.request,
    admin,
  };
  /** 목록, `total`, 상세, 파일이 모두 같은 답이어야 한다. */
  async function visibleTo(who: keyof typeof viewers): Promise<string[]> {
    const request = viewers[who];
    const list = (await (await request.get(`/api/programs?q=${owner.name}`)).json()) as {
      items: { id: string }[];
      total: number;
    };
    expect(list.total).toBe(list.items.length);
    const seen = [];
    for (const visibility of visibilities) {
      const { id, file } = programs[visibility]!;
      const listed = list.items.some((item) => item.id === id);
      const wanted = listed ? 200 : 404;
      expect((await request.get(`/api/programs/${id}`)).status()).toBe(wanted);
      expect((await request.get(`/api/files/${file}`)).status()).toBe(wanted);
      if (listed) seen.push(visibility);
    }
    return seen;
  }
  const before = { visitor: ["public"], other: ["public", "members"], owner: [...visibilities] };
  for (const [who, seen] of Object.entries(before)) {
    expect(await visibleTo(who as keyof typeof viewers), who).toEqual(seen);
  }

  // 한 기기는 수정하던 중이고, 다른 탭은 목록, 방문자는 상세를 보고 있다.
  const editing = await openPage(phone, `/programs/${programs.public!.id}/edit`);
  await editing.getByLabel("한 줄 소개").fill("정지된 뒤의 저장");
  const mine = await openPage(phone, "/my/programs");
  await expect(heading(mine, "내 프로그램")).toBeVisible();
  const visitorPage = await openPage(
    await openContext(browser),
    `/programs/${programs.public!.id}`,
  );
  await expect(heading(visitorPage, programs.public!.name)).toBeVisible();

  const page = await openAdmin(browser, `/admin/members?q=${owner.email}`);
  await button(page, `${subject(owner)} 정지`).click();
  await button(page.getByRole("dialog"), "정지").click();
  await expect(status(page, "을 정지했습니다.")).toBeVisible();

  await button(editing, "저장").click();
  await expect(heading(editing, "로그인")).toBeVisible();
  expect((await programRow(programs.public!.id))!.summary).toBe("관리 확인");
  await mine.reload();
  await expect(heading(mine, "로그인")).toBeVisible();
  expect((await phone.request.get("/api/me")).status()).toBe(401);
  await visitorPage.reload();
  await expect(heading(visitorPage, NOT_FOUND)).toBeVisible();

  for (const who of ["visitor", "other", "owner"] as const) {
    expect(await visibleTo(who), who).toEqual([]);
  }
  expect(await visibleTo("admin")).toEqual([...visibilities]);

  await test.step("관리자에게는 목록, 홈, 상세에 정지 표시가 있다", async () => {
    await page.getByRole("link", { name: `${subject(owner)} 프로그램 보기`, exact: true }).click();
    await expect(status(page, "프로그램 3개")).toBeVisible();
    await expect(page.getByText(SUSPENDED)).toHaveCount(3);
    await page.goto(`/?q=${owner.name}`);
    await expect(page.getByText(SUSPENDED)).toHaveCount(3);
    await page.goto(`/programs/${programs.private!.id}`);
    await expect(page.getByText(SUSPENDED)).toHaveCount(1);
  });

  await page.goto(`/admin/members?q=${owner.email}`);
  await button(page, `${subject(owner)} 정지 해제`).click();
  await button(page.getByRole("dialog"), "정지 해제").click();
  await expect(status(page, "의 정지를 해제했습니다.")).toBeVisible();
  expect(await visibleTo("visitor")).toEqual(["public"]);
  expect(await visibleTo("other")).toEqual(["public", "members"]);
  // 정지하기 전의 쿠키는 되살아나지 않아 방문자와 같다.
  expect((await phone.request.get("/api/me")).status()).toBe(401);
  expect(await visibleTo("owner")).toEqual(["public"]);
  await page.goto(`/admin/programs?owner_id=${owner.id}`);
  await expect(status(page, "프로그램 3개")).toBeVisible();
  await expect(page.getByText(SUSPENDED)).toHaveCount(0);
});

test("재설정 링크로 비밀번호를 바꾸고, 정지하면 남은 링크는 쓸 수 없다", async ({ browser }) => {
  const [used, revoked] = await addMembers(
    ["used", "revoked"].map((kind) => {
      const run = unique(kind);
      return { email: `${run}@example.com`, name: run };
    }),
  );
  const page = await openAdmin(browser, "/admin/members");
  async function makeLink(member: Member): Promise<string> {
    await page.goto(`/admin/members?q=${member.email}`);
    await button(page, `${subject(member)} 재설정 링크`).click();
    await button(page, "링크 만들기").click();
    const url = await page.getByRole("textbox", { name: "재설정 링크" }).inputValue();
    await button(page, "닫기").click();
    return url;
  }
  async function savePassword(url: string): Promise<Page> {
    const visitor = await openPage(await openContext(browser), url);
    await expect(heading(visitor, "새 비밀번호 정하기")).toBeVisible();
    await visitor.getByRole("textbox", { name: "새 비밀번호" }).fill("new-password-0123456789");
    await visitor.getByRole("button", { name: /저장/ }).click();
    return visitor;
  }

  const links = [await makeLink(used!), await makeLink(revoked!)];
  await expect(heading(await savePassword(links[0]!), "로그인")).toBeVisible();
  const session = await openContext(browser, used!.token);
  expect((await session.request.get("/api/me")).status()).toBe(401);

  await setStatus(revoked!, "suspended");
  await expect(heading(await savePassword(links[1]!), "이 링크는 쓸 수 없습니다")).toBeVisible();
});

test("상태를 바꾼 응답을 잃어도 실제 상태를 보고 판단한다", async ({ browser }) => {
  // 이메일의 앞 100자가 같아 검색으로는 둘 다 나온다.
  const run = unique("lost");
  const prefix = `${run}-${"a".repeat(63 - run.length - 1)}@${"b".repeat(60)}.`;
  const [target, twin] = await addMembers(
    ["one", "two"].map((end) => ({
      email: `${prefix}${end}.example.com`,
      name: run,
      status: "pending" as const,
    })),
  );
  const page = await openAdmin(browser, `/admin/members?q=${run}`);

  await test.step("서버가 처리했으면 성공으로 알린다", async () => {
    const lost = await loseResponse(page, `/api/admin/users/${target!.id}`, "PATCH");
    await button(page, `${subject(target!)} 승인`).click();
    await button(page.getByRole("dialog"), "승인").click();
    await expect(status(page, `${run}님(${target!.email})의 가입을 승인했습니다.`)).toBeVisible();
    expect(lost).toEqual([200]);
    expect([await statusOf(target!), await statusOf(twin!)]).toEqual(["active", "pending"]);
    await expect(rowOf(page, target!.email)).toContainText("활성");
    await expect(rowOf(page, twin!.email)).toContainText("승인 대기");
    await page.unrouteAll();
  });

  await test.step("서버에 닿지 않았으면 오류를 보여 주고, 다시 누르면 된다", async () => {
    const url = `**/api/admin/users/${twin!.id}`;
    await page.route(url, (route) => route.abort("connectionrefused"));
    await button(page, `${subject(twin!)} 승인`).click();
    const dialog = page.getByRole("dialog");
    await button(dialog, "승인").click();
    await expect(dialog).toContainText(CONNECTION);
    // 이메일이 비슷한 다른 회원은 이미 활성이다. 그것을 보고 성공으로 여기면 안 된다.
    expect(await statusOf(twin!)).toBe("pending");
    await page.unroute(url);
    await button(dialog, "승인").click();
    await expect(status(page, "의 가입을 승인했습니다.")).toBeVisible();
    expect(await statusOf(twin!)).toBe("active");
  });
});

test("서버가 거절한 이유를 대화 상자에 그대로 알린다", async ({ browser }) => {
  const member = await addMember("refused");
  const page = await openAdmin(browser, `/admin/members?q=${member.email}`);
  const dialog = page.getByRole("dialog");

  await test.step("마지막 관리자", async () => {
    // 화면에는 본인을 정지하는 버튼이 없으므로 요청의 대상만 본인으로 바꿔 실제 서버의 답을 받는다.
    const url = `**/api/admin/users/${member.id}`;
    await page.route(url, (route) =>
      route.continue({ url: route.request().url().replace(member.id, adminId) }),
    );
    await button(page, `${subject(member)} 정지`).click();
    await button(dialog, "정지").click();
    await expect(dialog.getByRole("alert")).toHaveText("마지막 관리자는 정지할 수 없습니다.");
    await button(dialog, "취소").click();
    await page.unroute(url);
    expect(await statusOf(member)).toBe("active");
    expect((await admin.get("/api/me")).status()).toBe(200);
  });

  await test.step("메일 서버가 있음", async () => {
    await setMail("127.0.0.1");
    try {
      await button(page, `${subject(member)} 재설정 링크`).click();
      await button(dialog, "링크 만들기").click();
      await expect(dialog.getByRole("alert")).toHaveText(
        "메일 서버가 있어 재설정 링크를 직접 만들 수 없습니다.",
      );
      await expect(page.getByRole("textbox", { name: "재설정 링크" })).toHaveCount(0);
    } finally {
      await setMail(null);
    }
    await button(dialog, "링크 만들기").click();
    await expect(page.getByRole("textbox", { name: "재설정 링크" })).toBeVisible();
  });
});

test("다른 관리자가 정지한 관리자는 두 화면 모두 다음 동작에서 로그인으로 간다", async ({
  browser,
}) => {
  const second = await addMember("second-admin", { role: "admin" });
  const target = await addMember("untouched", { status: "pending" });
  const context = await openContext(browser, second.token);
  const members = await openPage(context, `/admin/members?q=${target.email}`);
  await button(members, `${subject(target)} 승인`).click();
  const programs = await openPage(context, "/admin/programs");
  await expect(status(programs, "프로그램")).toBeVisible();
  const link = await context.request.post(`/api/admin/users/${target.id}/reset-link`, { headers });
  expect(link.status()).toBe(201);

  const page = await openAdmin(browser, `/admin/members?q=${second.email}`);
  await button(page, `${subject(second)} 정지`).click();
  await expect(page.getByRole("dialog")).toContainText("모든 회원의 쓰지 않은 재설정 링크가 무효");
  await button(page.getByRole("dialog"), "정지").click();
  await expect(status(page, "을 정지했습니다.")).toBeVisible();

  await button(members.getByRole("dialog"), "승인").click();
  await expect(heading(members, "로그인")).toBeVisible();
  expect(await statusOf(target)).toBe("pending");
  // 로그인이 끝난 쿠키의 목록은 방문자용이다. 관리 화면에 그대로 보이면 안 된다.
  await programs.getByRole("searchbox").fill("chk");
  await expect(heading(programs, "로그인")).toBeVisible();

  const { url } = (await link.json()) as { url: string };
  const visitor = await openPage(await openContext(browser), url);
  await visitor.getByRole("textbox", { name: "새 비밀번호" }).fill("new-password-0123456789");
  await visitor.getByRole("button", { name: /저장/ }).click();
  await expect(heading(visitor, "이 링크는 쓸 수 없습니다")).toBeVisible();
});

test("처리해서 쪽이 비면 마지막 쪽으로 옮긴다", async ({ browser }) => {
  test.slow();
  const run = unique("pages");
  const members = await addMembers(
    Array.from({ length: 25 }, (_, index) => ({
      email: `${run}-${String(index).padStart(2, "0")}@example.com`,
      name: run,
    })),
  );
  const { request } = await openContext(browser, members[24]!.token);
  const names = Array.from({ length: 25 }, (_, i) => `${run} ${String(i).padStart(2, "0")}`);
  const programs: Program[] = [];
  for (const name of names) programs.push(await register(request, { name, visibility: "private" }));

  const page = await openAdmin(browser, `/admin/members?q=${run}&status=active&page=2`);
  const rows = page.getByRole("table").getByRole("row").filter({ has: page.getByRole("cell") });

  await test.step("회원", async () => {
    // 최근 가입순이므로 2쪽에는 가장 먼저 만든 회원만 있다.
    await expect(rows).toHaveCount(1);
    await button(page, `${subject(members[0]!)} 정지`).click();
    await button(page.getByRole("dialog"), "정지").click();
    const notice = status(page, `${run}님(${members[0]!.email})을 정지했습니다.`);
    await expect(rows).toHaveCount(24);
    await expect(notice).toBeFocused();
    await expect(status(page, "회원 24명")).toBeVisible();
    await expect(page).toHaveURL(`/admin/members?q=${run}&status=active`);
  });

  await test.step("주소로 직접 연 빈 쪽은 옮기지 않는다", async () => {
    await page.goto(`/admin/members?q=${run}&page=9`);
    await expect(status(page, "이 쪽에는 회원이 없습니다.")).toBeVisible();
    await page.getByRole("link", { name: "첫 쪽으로" }).click();
    await expect(status(page, "회원 25명")).toBeVisible();
  });

  await test.step("프로그램", async () => {
    await page.goto(`/admin/programs?q=${run}&sort=name&page=2`);
    await expect(rows).toHaveCount(1);
    await button(page, `${names[24]} 삭제`).click();
    await button(page, "프로그램 삭제").click();
    await expect(rows).toHaveCount(24);
    await expect(status(page, `${names[24]} 프로그램을 삭제했습니다.`)).toBeFocused();
    await expect(status(page, "프로그램 24개")).toBeVisible();
    const { search } = new URL(page.url());
    expect(Object.fromEntries(new URLSearchParams(search))).toEqual({ q: run, sort: "name" });
  });

  for (const { id } of programs.slice(0, 24)) {
    expect((await admin.delete(`/api/programs/${id}`)).status()).toBe(204);
  }
});

test("관리자가 지우면 그 프로그램과 파일만 지워진다", async ({ browser }) => {
  test.slow();
  const owner = await addMember("delete");
  const mine = await openContext(browser, owner.token);
  const target = await register(mine.request, { name: owner.name, visibility: "private" });
  // 이름이 같은 남의 프로그램은 남아야 한다.
  const twinOwner = await addMember("delete-twin");
  const twinContext = await openContext(browser, twinOwner.token);
  const twin = await register(twinContext.request, { name: owner.name });
  const files = [
    await upload(mine.request, target.id, "icon", PNG),
    await upload(mine.request, target.id, "screenshot", PNG),
    await upload(mine.request, target.id, "installer", ZIP),
  ];
  const twinFile = await upload(twinContext.request, twin.id, "icon", PNG);
  const before = await readRows();

  const page = await openAdmin(browser, `/admin/programs?q=${owner.name}`);
  await expect(status(page, "프로그램 2개")).toBeVisible();
  await button(rowOf(page, "비공개"), `${owner.name} 삭제`).click();
  const dialog = page.getByRole("dialog");
  await expect(dialog).toContainText(`등록자 ${owner.name}`);
  await expect(dialog).toContainText("이미지 2장과 설치 파일 1개도 함께 지워집니다.");
  await button(dialog, "프로그램 삭제").click();
  await expect(status(page, "프로그램을 삭제했습니다.")).toBeFocused();
  await expect(status(page, "프로그램 1개")).toBeVisible();
  await expect(rowOf(page, twinOwner.name)).toBeVisible();
  await expect(page).toHaveURL(`/admin/programs?q=${owner.name}`);

  const after = await readRows();
  const without = (table: string, key: string) =>
    before[table]!.filter((row) => plainId(row[key]!) !== plainId(target.id));
  expect(after.programs).toEqual(without("programs", "id"));
  expect(after.program_files).toEqual(without("program_files", "program_id"));
  expect(after.program_files).toHaveLength(before.program_files!.length - 3);
  for (const file of files) expect((await admin.get(`/api/files/${file}`)).status()).toBe(404);
  expect((await admin.get(`/api/files/${twinFile}`)).status()).toBe(200);
  const me = (await (await mine.request.get("/api/me")).json()) as {
    storage: { used_bytes: number };
  };
  expect(me.storage.used_bytes).toBe(0);
});

test("다른 곳에서 먼저 지웠거나 응답을 잃어도 이미 삭제됐다고 알린다", async ({ browser }) => {
  const owner = await addMember("gone");
  const { request } = await openContext(browser, owner.token);
  const names = ["열기 전", "연 뒤", "응답", "연결", "상세"].map((end) => `${owner.name} ${end}`);
  const [early, open, lost, refused, detail] = await Promise.all(
    names.map((name) => register(request, { name })),
  );
  const page = await openAdmin(browser, `/admin/programs?owner_id=${owner.id}`);
  const remove = async ({ id }: Program) =>
    expect((await request.delete(`/api/programs/${id}`, { headers })).status()).toBe(204);
  const gone = status(page, "이미 삭제된 프로그램입니다.");
  const dialog = page.getByRole("dialog");
  await expect(status(page, "프로그램 5개")).toBeVisible();

  await remove(early!);
  await button(page, `${early!.name} 삭제`).click();
  await expect(gone).toBeFocused();
  await expect(dialog).toHaveCount(0);
  await expect(status(page, "프로그램 4개")).toBeVisible();

  await button(page, `${open!.name} 삭제`).click();
  await expect(dialog).toContainText("등록한 회원에게 알림이 가지 않습니다.");
  await expect(gone).toHaveCount(0);
  await remove(open!);
  await button(dialog, "프로그램 삭제").click();
  await expect(gone).toBeFocused();
  await expect(status(page, "프로그램 3개")).toBeVisible();

  const responses = await loseResponse(page, `/api/programs/${lost!.id}`, "DELETE");
  await button(page, `${lost!.name} 삭제`).click();
  await button(dialog, "프로그램 삭제").click();
  await expect(gone).toBeFocused();
  expect(responses).toEqual([204]);
  await expect(status(page, "프로그램 2개")).toBeVisible();

  const url = `**/api/programs/${refused!.id}`;
  await page.route(url, (route) =>
    route.request().method() === "DELETE" ? route.abort("connectionrefused") : route.fallback(),
  );
  await button(page, `${refused!.name} 삭제`).click();
  await button(dialog, "프로그램 삭제").click();
  await expect(dialog).toContainText(CONNECTION);
  expect(await programRow(refused!.id)).toBeDefined();
  await button(dialog, "취소").click();
  await expect(button(page, `${refused!.name} 삭제`)).toBeFocused();

  await test.step("상세에서 지우면 관리 목록으로 간다", async () => {
    await page.getByRole("link", { name: detail!.name, exact: true }).click();
    await button(page, "삭제").click();
    await expect(dialog).toContainText(`등록자 ${owner.name}`);
    await button(dialog, "프로그램 삭제").click();
    await expect(heading(page, "프로그램 관리")).toBeVisible();
    await expect(page).toHaveURL("/admin/programs");
    await expect(status(page, `${detail!.name} 프로그램을 삭제했습니다.`)).toBeVisible();
    await page.reload();
    await expect(heading(page, "프로그램 관리")).toBeVisible();
    await expect(status(page, "프로그램을 삭제했습니다.")).toHaveCount(0);
  });
});

test("모든 프로그램을 조건으로 찾고, 남의 비공개 프로그램을 고친다", async ({ browser }) => {
  const owner = await addMember("filter");
  const other = await addMember("filter-other");
  const { request } = await openContext(browser, owner.token);
  const secret = await register(request, {
    name: `${owner.name} 100%_비밀`,
    type: "website",
    website_url: "https://example.com",
    visibility: "private",
    tags: ["관리태그"],
  });
  await register(request, { name: `${owner.name} 공개`, status: "stopped" });
  await register((await openContext(browser, other.token)).request, {
    name: `${owner.name} 남의 것`,
    tags: ["관리태그"],
  });
  const page = await openAdmin(browser, `/admin/programs?owner_id=${owner.id.toUpperCase()}`);
  const count = (text: string) => expect(status(page, text)).toBeVisible();
  const condition = button(page, `등록자: ${owner.name} 조건 지우기`);

  await count("프로그램 2개");
  await expect(condition).toBeVisible();
  await expect(page.getByLabel("공개 범위")).toHaveCount(0);

  await test.step("등록자와 다른 조건을 함께 쓴다", async () => {
    if (test.info().project.name === "360px") await button(page, "필터").click();
    await page.getByLabel("종류").selectOption({ label: "웹사이트" });
    await count("프로그램 1개");
    await expect(rowOf(page, secret.name)).toContainText("비공개");
    if (test.info().project.name === "360px") {
      await expect(button(page, "필터 (1)")).toBeVisible();
    }
    await page.getByLabel("상태").selectOption({ label: "중단" });
    await count("조건에 맞는 프로그램이 없습니다.");
    await expect(button(page, "등록자: 선택한 회원 조건 지우기")).toBeVisible();
    await page.goBack();
    await count("프로그램 1개");
    await expect(condition).toBeVisible();
  });

  await test.step("특수 문자는 글자 그대로, 등록자 이름은 찾지 않는다", async () => {
    await page.goto(`/admin/programs?q=${encodeURIComponent("100%_")}&owner_id=${owner.id}`);
    await count("프로그램 1개");
    await page.goto(`/admin/programs?q=${other.name}`);
    await count("조건에 맞는 프로그램이 없습니다.");
    await page.goto(`/admin/programs?q=${owner.name}&tag=${encodeURIComponent("관리태그")}`);
    await count("프로그램 2개");
    await expect(rowOf(page, other.name)).toBeVisible();
    // 회원 ID가 아닌 값은 보내지 않는다.
    await page.goto(`/admin/programs?q=${owner.name}&owner_id=wrong`);
    await count("프로그램 3개");
  });

  await test.step("고친 값만 바뀌고 소유자와 공개 범위는 그대로다", async () => {
    const before = await programRow(secret.id);
    await page.getByRole("link", { name: `${secret.name} 수정`, exact: true }).click();
    // 옮기기 전 목록의 검색 입력란도 이름에 같은 말이 있다.
    await expect(heading(page, "프로그램 수정")).toBeVisible();
    await page.getByLabel("한 줄 소개").fill("관리자가 고침");
    await button(page, "저장").click();
    await expect(heading(page, secret.name)).toBeVisible();
    const after = await programRow(secret.id);
    expect(after).toEqual({
      ...before,
      summary: "관리자가 고침",
      updated_at: after!.updated_at,
    });
    expect(after!.updated_at).not.toBe(before!.updated_at);
  });
});

test("회원 검색은 특수 문자, 대문자, 조합형 한글을 서버와 같게 다룬다", async ({ browser }) => {
  const run = unique("search");
  const members = await addMembers([
    { email: `${run}-a_b@example.com`, name: `${run} 홍길동` },
    { email: `${run}-axb@example.com`, name: `${run} 50% 할인`, status: "suspended" },
  ]);
  const page = await openAdmin(browser, "/admin/members");
  const search = page.getByRole("searchbox");
  const only = async (text: string, member: Member) => {
    await search.fill(text);
    await expect(status(page, "회원 1명")).toBeVisible();
    await expect(rowOf(page, member.email)).toBeVisible();
  };
  await only(`${run}-A_B`.toUpperCase(), members[0]!);
  await only(`${run} 50%`, members[1]!);
  await only(`${run} 홍길동`.normalize("NFD"), members[0]!);

  await search.fill(run);
  await expect(status(page, "회원 2명")).toBeVisible();
  await page.getByLabel("상태").selectOption({ label: "정지 (가입 거절 포함)" });
  await expect(status(page, "회원 1명")).toBeVisible();
  await expect(rowOf(page, members[1]!.email)).toBeVisible();
  await page.goBack();
  await expect(status(page, "회원 2명")).toBeVisible();
});
