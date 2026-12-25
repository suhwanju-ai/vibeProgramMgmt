import { QueryClientProvider } from "@tanstack/react-query";
import { render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter } from "react-router";
import { RouterProvider } from "react-router/dom";
import { describe, expect, it, vi } from "vitest";

import { createQueryClient } from "../../api/query-client";
import { routes } from "../../routes";
import { signupSchema } from "./signup";

function errorResponse(status: number, code: string, fields = {}, headers = {}) {
  return Response.json(
    { error: { code, message: `${code} 문구`, fields, request_id: "req-1" } },
    { status, headers },
  );
}

const accepted = () => Response.json({ message: "받았습니다." }, { status: 202 });

function stubFetch(...results: (() => Response | Promise<Response>)[]) {
  const mock = vi.fn<typeof fetch>();
  for (const result of results) mock.mockImplementationOnce(async () => result());
  vi.stubGlobal("fetch", mock);
  return mock;
}

async function openSignup() {
  const queryClient = createQueryClient();
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={createMemoryRouter(routes, { initialEntries: ["/signup"] })} />
    </QueryClientProvider>,
  );
  await screen.findByRole("heading", { level: 1, name: "가입 신청" });
  return queryClient;
}

const nameInput = () => screen.getByLabelText("이름");
const emailInput = () => screen.getByLabelText("이메일");
const passwordInput = () => screen.getByLabelText("비밀번호");
const submitButton = () => screen.getByRole("button", { name: /^가입 신청/ });

async function fillAndSubmit() {
  await userEvent.type(nameInput(), " 홍길동 ");
  await userEvent.type(emailInput(), "user@example.com");
  await userEvent.type(passwordInput(), " correct-horse {Enter}");
}

describe("signupSchema", () => {
  const valid = { name: "홍길동", email: "user@example.com", password: "a".repeat(10) };

  it.each([
    ["name", "", "이름을 입력해 주세요."],
    ["name", "   ", "이름을 입력해 주세요."],
    ["name", "가".repeat(51), "50자까지 입력할 수 있습니다."],
    ["email", "", "이메일을 입력해 주세요."],
    ["email", "user@example", "이메일 형식이 올바르지 않습니다."],
    ["email", `${"a".repeat(243)}@example.com`, "254자까지 입력할 수 있습니다."],
    ["password", "", "비밀번호를 입력해 주세요."],
    ["password", "a".repeat(9), "10자 이상 입력해 주세요."],
    ["password", "a".repeat(129), "128자까지 입력할 수 있습니다."],
  ])("%s가 %j이면 오류는 하나다", (field, value, message) => {
    const result = signupSchema.safeParse({ ...valid, [field]: value });
    expect(result.error?.issues.map((issue) => issue.message)).toEqual([message]);
  });

  it("경계 길이를 NFC 코드 포인트로 센다", () => {
    const parse = (values: object) => signupSchema.safeParse({ ...valid, ...values }).success;
    expect(parse({ name: "가".normalize("NFD").repeat(50) })).toBe(true);
    expect(parse({ email: `${"a".repeat(242)}@example.com` })).toBe(true);
    expect(parse({ password: "😀".repeat(128) })).toBe(true);
    expect(parse({ password: "😀".repeat(9) })).toBe(false);
    expect(parse({ password: "가".normalize("NFD").repeat(9) })).toBe(false);
  });
});

describe("가입 화면", () => {
  it("신청하면 안내로 바꾸고 h1에 초점을 두며 비밀번호를 남기지 않는다", async () => {
    const fetchMock = stubFetch(accepted);
    const queryClient = await openSignup();

    await fillAndSubmit();

    const heading = await screen.findByRole("heading", { name: "가입 신청을 받았습니다" });
    expect(heading).toHaveFocus();
    expect(document.title).toBe("가입 신청을 받았습니다 | 프로그램 포털");
    expect(screen.queryByLabelText("비밀번호")).not.toBeInTheDocument();

    const [path, init] = fetchMock.mock.calls[0]!;
    expect(path).toBe("/api/auth/signup");
    expect(init?.method).toBe("POST");
    // 비밀번호의 공백만 그대로 보낸다.
    expect(JSON.parse(String(init?.body))).toEqual({
      name: "홍길동",
      email: "user@example.com",
      password: " correct-horse ",
    });
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it("빈 양식은 보내지 않고 첫 오류로 초점을 옮기며, 고치면 오류를 지운다", async () => {
    const fetchMock = stubFetch();
    await openSignup();

    await userEvent.click(submitButton());

    await waitFor(() => expect(nameInput()).toHaveFocus());
    expect(nameInput()).toBeInvalid();
    expect(nameInput()).toHaveAccessibleDescription(
      "다른 회원에게 표시됩니다. 오류: 이름을 입력해 주세요.",
    );
    expect(emailInput()).toBeInvalid();
    expect(passwordInput()).toBeInvalid();
    expect(fetchMock).not.toHaveBeenCalled();

    await userEvent.type(nameInput(), "홍");
    await waitFor(() => expect(nameInput()).toBeValid());
    expect(emailInput()).toBeInvalid();
  });

  it("서버의 입력 오류를 입력란에 보여 준다", async () => {
    stubFetch(() =>
      errorResponse(422, "VALIDATION_ERROR", { password: "서버 문구", email: "서버 문구" }),
    );
    await openSignup();

    await fillAndSubmit();

    await waitFor(() => expect(emailInput()).toHaveFocus());
    expect(emailInput()).toHaveAccessibleDescription("로그인할 때 사용합니다. 오류: 서버 문구");
    expect(passwordInput()).toBeInvalid();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it.each([{}, { role: "알 수 없음" }, { role: "알 수 없음", email: "서버 문구" }])(
    "입력란에 다 보여 줄 수 없는 오류 %j는 알림에 보여 준다",
    async (fields) => {
      stubFetch(() => errorResponse(422, "VALIDATION_ERROR", fields));
      await openSignup();

      await fillAndSubmit();

      const alert = await screen.findByRole("alert");
      expect(alert).toHaveTextContent("VALIDATION_ERROR 문구");
      expect(alert).toHaveFocus();
    },
  );

  it("횟수 제한은 다시 시도할 시각을 보여 주고, 입력을 유지해 다시 보낼 수 있다", async () => {
    stubFetch(
      () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "600" }),
      accepted,
    );
    await openSignup();

    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent(
      /^RATE_LIMITED 문구 (내일 )?오[전후] \d+:\d\d 이후 다시 시도할 수 있습니다\.$/,
    );
    expect(passwordInput()).toHaveValue(" correct-horse ");

    await userEvent.click(submitButton());
    await screen.findByRole("heading", { name: "가입 신청을 받았습니다" });
  });

  it("서버 오류에는 오류 번호를 보여 준다", async () => {
    stubFetch(() => errorResponse(500, "INTERNAL_ERROR"));
    await openSignup();

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent("오류 번호 req-1");
  });

  it("보내는 동안 다시 눌러도 한 번만 보내고 초점을 유지한다", async () => {
    let respond!: (response: Response) => void;
    const fetchMock = stubFetch(() => new Promise((resolve) => (respond = resolve)));
    await openSignup();
    await userEvent.type(nameInput(), "홍길동");
    await userEvent.type(emailInput(), "user@example.com");
    await userEvent.type(passwordInput(), "correct-horse");

    await userEvent.dblClick(submitButton());

    await waitFor(() => expect(submitButton()).toHaveTextContent("가입 신청 중…"));
    expect(submitButton()).toHaveAttribute("aria-disabled", "true");
    expect(submitButton()).toHaveFocus();
    expect(screen.getByRole("status")).toHaveTextContent("가입 신청을 보내고 있습니다.");
    await userEvent.click(submitButton());
    expect(fetchMock).toHaveBeenCalledTimes(1);

    respond(accepted());
    await screen.findByRole("heading", { name: "가입 신청을 받았습니다" });
  });

  it("비밀번호 표시 버튼은 제출하지 않고 입력란 종류만 바꾼다", async () => {
    const fetchMock = stubFetch();
    await openSignup();
    const toggle = screen.getByRole("button", { name: "비밀번호 표시" });
    expect(passwordInput()).toHaveAttribute("type", "password");

    await userEvent.click(toggle);

    expect(passwordInput()).toHaveAttribute("type", "text");
    expect(toggle).toHaveAttribute("aria-pressed", "true");
    expect(passwordInput()).toBeValid();
    expect(fetchMock).not.toHaveBeenCalled();
  });
});
