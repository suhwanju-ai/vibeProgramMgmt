import { expect, test } from "@playwright/test";

const password = process.env.E2E_PASSWORD!;
const adminEmail = process.env.E2E_ADMIN_EMAIL!;
const headers = { Origin: process.env.E2E_ORIGIN! };

/** 가입하고, 관리자가 승인하고, 로그인한 상태를 남긴다. 승인 화면은 4단계에 생기므로 API로 승인한다. */
test("회원을 준비한다", async ({ page, playwright, baseURL }) => {
  const email = `e2e-${Date.now()}@example.com`;

  await page.goto("/signup");
  await page.getByLabel("이름").fill("시험 회원");
  await page.getByLabel("이메일").fill(email);
  await page.getByRole("textbox", { name: "비밀번호" }).fill(password);
  await page.getByRole("button", { name: "가입 신청" }).click();
  await expect(page.getByRole("heading", { name: "가입 신청을 받았습니다" })).toBeVisible();

  const admin = await playwright.request.newContext({ baseURL, extraHTTPHeaders: headers });
  const login = await admin.post("/api/auth/login", { data: { email: adminEmail, password } });
  expect(login.ok()).toBe(true);
  const users = await admin.get("/api/admin/users?status=pending");
  const { items } = (await users.json()) as { items: { id: string; email: string }[] };
  const { id } = items.find((user) => user.email === email)!;
  const approval = await admin.patch(`/api/admin/users/${id}`, { data: { status: "active" } });
  expect(approval.ok()).toBe(true);
  await admin.dispose();

  await page.goto("/login");
  await page.getByLabel("이메일").fill(email);
  await page.getByRole("textbox", { name: "비밀번호" }).fill(password);
  await page.getByRole("button", { name: "로그인" }).click();
  await expect(page.getByRole("button", { name: "로그아웃" })).toBeVisible();
  await expect(page.getByRole("heading", { level: 1, name: "프로그램" })).toBeVisible();

  await page.context().storageState({ path: process.env.E2E_MEMBER_STATE! });
});
