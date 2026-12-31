import { type QueryClient, useMutation, useQuery } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { RouteObject } from "react-router";
import { describe, expect, it } from "vitest";

import { api } from "../../api/client";
import { AppShell } from "../../components/AppShell";
import { PageHeading } from "../../components/PageHeading";
import { LoginPage } from "../../pages/LoginPage";
import { ProgramsPage } from "../../pages/ProgramsPage";
import { errorResponse, member, renderApp, stubApi } from "../../test-utils";
import { GuestOnly, RequireMember } from "./guards";
import { loginSchema } from "./login";

const signedIn = () => Response.json(member);
const signedOut = () => errorResponse(401, "UNAUTHENTICATED");
const noContent = () => new Response(null, { status: 204 });
const offline = () => Promise.reject<Response>(new TypeError("Failed to fetch"));

const emailInput = () => screen.getByLabelText("이메일");
const passwordInput = () => screen.getByLabelText("비밀번호");
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });
// jsdom은 화면 너비를 모르므로 사이드바와 휴대폰용 막대의 버튼이 함께 나온다.
const logoutButton = () => screen.getAllByRole("button", { name: "로그아웃" })[0]!;

async function fillAndSubmit() {
  await userEvent.type(emailInput(), " user@example.com ");
  await userEvent.type(passwordInput(), " pw {Enter}");
}

/** 1단계에는 아직 없는 회원 화면 */
function MemberPage() {
  const save = useMutation({ mutationFn: () => api.put("/api/me/github-token") });
  return (
    <>
      <PageHeading screenName="회원 화면">회원 화면</PageHeading>
      <button type="button" onClick={() => save.mutate()}>
        저장
      </button>
    </>
  );
}
const memberRoutes: RouteObject[] = [
  {
    Component: AppShell,
    children: [
      { index: true, Component: ProgramsPage },
      { Component: GuestOnly, children: [{ path: "login", Component: LoginPage }] },
      { Component: RequireMember, children: [{ path: "secret", Component: MemberPage }] },
    ],
  },
];

it("로그인 비밀번호는 10자 규칙을 검사하지 않는다", () => {
  const messages = (password: string) =>
    loginSchema
      .safeParse({ email: "user@example.com", password })
      .error?.issues.map((issue) => issue.message);
  expect(messages("a")).toBeUndefined();
  expect(messages("")).toEqual(["비밀번호를 입력해 주세요."]);
  expect(messages("a".repeat(129))).toEqual(["128자까지 입력할 수 있습니다."]);
});

describe("로그인", () => {
  it("성공하면 기록을 바꿔 홈으로 가고 비밀번호를 남기지 않는다", async () => {
    const { calls } = stubApi({ "POST /api/auth/login": [signedIn] });
    const { router, queryClient } = renderApp("/login");
    await heading("로그인");

    await fillAndSubmit();

    expect(await heading("프로그램")).toHaveFocus();
    expect(router.state.historyAction).toBe("REPLACE");
    expect(JSON.parse(String(calls[0]![1]?.body))).toEqual({
      email: "user@example.com",
      password: " pw ",
    });
    expect(screen.queryByRole("link", { name: "가입" })).not.toBeInTheDocument();
    await waitFor(() => expect(queryClient.getMutationCache().getAll()).toEqual([]));
  });

  it.each([
    ["%2Fsecret", "/secret"],
    ["%2F%2Fevil.example", "/"],
    ["https%3A%2F%2Fevil.example", "/"],
  ])("next=%s이면 %s로 간다", async (next, expected) => {
    stubApi({ "POST /api/auth/login": [signedIn] });
    const { router } = renderApp(`/login?next=${next}`, memberRoutes);
    await heading("로그인");

    await fillAndSubmit();

    await waitFor(() => expect(router.state.location.pathname).toBe(expected));
  });

  it("틀리면 알림을 보여 주고 비밀번호만 비우며 입력란 오류는 없다", async () => {
    stubApi({
      "POST /api/auth/login": [() => errorResponse(401, "INVALID_CREDENTIALS")],
    });
    const { router } = renderApp("/login");
    await heading("로그인");

    await fillAndSubmit();

    const alert = await screen.findByRole("alert");
    expect(alert).toHaveTextContent("INVALID_CREDENTIALS 문구");
    expect(alert).toHaveFocus();
    expect(emailInput()).toHaveValue("user@example.com");
    expect(emailInput()).toBeValid();
    expect(passwordInput()).toHaveValue("");
    expect(passwordInput()).toBeValid();
    expect(router.state.location.pathname).toBe("/login");
  });

  it("승인 대기는 안내로 바꾸고, 돌아가면 next를 유지한 빈 양식이다", async () => {
    stubApi({ "POST /api/auth/login": [() => errorResponse(403, "ACCOUNT_PENDING")] });
    const { router } = renderApp("/login?next=%2Fsecret");
    await heading("로그인");

    await fillAndSubmit();

    expect(await heading("승인을 기다리고 있습니다")).toHaveFocus();
    await userEvent.click(screen.getByRole("button", { name: "로그인 화면으로" }));
    expect(await heading("로그인")).toHaveFocus();
    expect(passwordInput()).toHaveValue("");
    expect(router.state.location.search).toBe("?next=%2Fsecret");
  });

  it("정지된 계정은 서버 문구만 보여 준다", async () => {
    stubApi({ "POST /api/auth/login": [() => errorResponse(403, "ACCOUNT_SUSPENDED")] });
    renderApp("/login");
    await heading("로그인");

    await fillAndSubmit();

    expect((await screen.findByRole("alert")).textContent).toBe("ACCOUNT_SUSPENDED 문구");
  });

  it("횟수 제한은 다시 시도할 시각을 보여 준다", async () => {
    stubApi({
      "POST /api/auth/login": [
        () => errorResponse(429, "RATE_LIMITED", {}, { "Retry-After": "600" }),
      ],
    });
    renderApp("/login");
    await heading("로그인");

    await fillAndSubmit();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      /^RATE_LIMITED 문구 (내일 )?오[전후] \d+:\d\d 이후 다시 시도할 수 있습니다\.$/,
    );
    expect(passwordInput()).toHaveValue(" pw ");
  });

  it("서버의 입력 오류를 입력란에 보여 준다", async () => {
    stubApi({
      "POST /api/auth/login": [
        () => errorResponse(422, "VALIDATION_ERROR", { email: "서버 문구" }),
      ],
    });
    renderApp("/login");
    await heading("로그인");

    await fillAndSubmit();

    await waitFor(() => expect(emailInput()).toHaveFocus());
    expect(emailInput()).toHaveAccessibleDescription("오류: 서버 문구");
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("아직 없는 화면으로 가는 링크가 없다", async () => {
    stubApi();
    renderApp("/login");
    await heading("로그인");

    const paths = screen.getAllByRole("link").map((link) => link.getAttribute("href"));
    expect(new Set(paths)).toEqual(new Set(["#main", "/", "/signup", "/reset-password"]));
  });
});

describe("시작할 때", () => {
  it("확인하는 동안 양식과 방문자 링크를 보여 주지 않고, 늦으면 알린다", async () => {
    let respond!: (response: Response) => void;
    stubApi({ "GET /api/me": [() => new Promise((resolve) => (respond = resolve))] });
    renderApp("/login");

    expect(await screen.findByText("불러오는 중…")).toBeInTheDocument();
    expect(screen.queryByLabelText("이메일")).not.toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "가입" })).not.toBeInTheDocument();

    respond(signedOut());
    await heading("로그인");
    expect(screen.getByRole("link", { name: "가입" })).toBeInTheDocument();
  });

  it("401은 다시 시도하지 않고 방문자로 다룬다", async () => {
    const { counts } = stubApi();
    renderApp("/");
    await heading("프로그램");

    expect(counts["GET /api/me"]).toBe(1);
    const banner = within(screen.getByRole("banner"));
    expect(banner.getByRole("link", { name: "가입" })).toHaveAttribute("href", "/signup");
    expect(banner.getByRole("link", { name: "로그인" })).toHaveAttribute("href", "/login");
  });

  it.each(["/login", "/signup"])("회원이 %s을 열면 홈으로 보낸다", async (path) => {
    stubApi({ "GET /api/me": [signedIn] });
    const { router } = renderApp(path);

    await heading("프로그램");
    expect(router.state.location.pathname).toBe("/");
  });

  it("실패하면 방문자로 단정하지 않고, 다시 시도한 결과로 초점을 옮긴다", async () => {
    // 5xx는 한 번 저절로 다시 시도한다.
    const failed = () => errorResponse(500, "INTERNAL_ERROR");
    stubApi({ "GET /api/me": [failed, failed, signedIn] });
    renderApp("/");

    await screen.findByRole(
      "heading",
      { name: "화면을 불러오지 못했습니다" },
      { timeout: 3000 },
    );
    expect(screen.queryByRole("link", { name: "로그인" })).not.toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "다시 시도" }));
    const title = await heading("프로그램");
    await waitFor(() => expect(title).toHaveFocus());
  });

  it("실패해도 로그인 양식은 쓸 수 있고, 창으로 돌아와도 입력을 잃지 않는다", async () => {
    const { counts } = stubApi({ "GET /api/me": [offline] });
    renderApp("/login");
    await screen.findByRole("heading", { name: "로그인" }, { timeout: 3000 });
    await userEvent.type(emailInput(), "user@example.com");

    act(() => void document.dispatchEvent(new Event("visibilitychange")));

    expect(counts["GET /api/me"]).toBe(2);
    expect(emailInput()).toHaveValue("user@example.com");
  });
});

describe("로그아웃", () => {
  it("성공하면 캐시를 비우고 첫 화면에 방문자로 남아 알린다", async () => {
    const { calls } = stubApi({
      "GET /api/me": [signedIn],
      "POST /api/auth/logout": [noContent],
    });
    const { queryClient, router } = renderApp("/");
    await heading("프로그램");
    queryClient.setQueryData(["programs"], ["비공개"]);

    await userEvent.click(logoutButton());

    const notice = await screen.findByText("로그아웃했습니다.");
    await waitFor(() => expect(notice).toHaveFocus());
    expect(router.state.location.pathname).toBe("/");
    expect(calls.filter(([, init]) => init?.method === "POST").map(([path]) => path)).toEqual([
      "/api/auth/logout",
    ]);
    expect(router.state.location.search).toBe("");
    expect(queryClient.getQueryData(["programs"])).toBeUndefined();
    expect(queryClient.getQueryData(["me"])).toBeNull();
    expect(screen.queryByRole("button", { name: "로그아웃" })).not.toBeInTheDocument();
  });

  it("알림은 다시 열면 나오지 않는다", async () => {
    stubApi({ "GET /api/me": [signedIn], "POST /api/auth/logout": [noContent] });
    const { router } = renderApp("/");
    await heading("프로그램");
    await userEvent.click(logoutButton());
    await screen.findByText("로그아웃했습니다.");

    await act(() => router.navigate("/signup"));
    await act(() => router.navigate("/"));

    await heading("프로그램");
    expect(screen.queryByText("로그아웃했습니다.")).not.toBeInTheDocument();
  });

  it("로그아웃한 뒤 회원 화면을 열면 로그인 화면으로 보낸다", async () => {
    stubApi({ "GET /api/me": [signedIn], "POST /api/auth/logout": [noContent] });
    const { router } = renderApp("/secret", memberRoutes);
    await heading("회원 화면");
    await userEvent.click(logoutButton());
    await screen.findByText("로그아웃했습니다.");

    await act(() => router.navigate("/secret"));

    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fsecret");
    expect(screen.queryByText(/로그인이 끝났습니다/)).not.toBeInTheDocument();
  });

  it("첫 화면에서 다시 로그인했다가 또 로그아웃해도 알림을 남기지 않는다", async () => {
    stubApi({
      "GET /api/me": [signedIn, signedIn],
      "POST /api/auth/logout": [noContent],
    });
    const { queryClient, router } = renderApp("/", memberRoutes);
    await heading("프로그램");
    await userEvent.click(logoutButton());
    await screen.findByText("로그아웃했습니다.");

    // 다른 탭에서 로그인한 것을 알게 된다.
    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));
    await waitFor(() => expect(screen.queryByText("로그아웃했습니다.")).not.toBeInTheDocument());
    await userEvent.click(logoutButton());
    await screen.findByText("로그아웃했습니다.");
    await act(() => router.navigate("/secret"));

    await heading("로그인");
  });

  it.each(["/login", "/signup"])("%s의 둘러보기 링크는 첫 화면으로 간다", async (path) => {
    stubApi();
    const { router } = renderApp(path);

    await userEvent.click(await screen.findByRole("link", { name: "로그인 없이 둘러보기" }));

    await heading("프로그램");
    expect(router.state.location.pathname).toBe("/");
  });

  it("회원 화면에서 로그아웃하면 next 없이 옮긴다", async () => {
    stubApi({ "GET /api/me": [signedIn], "POST /api/auth/logout": [noContent] });
    const { router } = renderApp("/secret", memberRoutes);
    await heading("회원 화면");

    await userEvent.click(logoutButton());

    await screen.findByText("로그아웃했습니다.");
    expect(router.state.location).toMatchObject({ pathname: "/", search: "" });
  });

  it("실패하면 로그인 상태를 유지하고 알린다", async () => {
    stubApi({ "GET /api/me": [signedIn], "POST /api/auth/logout": [offline] });
    renderApp("/");
    await heading("프로그램");

    await userEvent.click(logoutButton());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "로그아웃하지 못했습니다. 다시 시도해 주세요.",
    );
    await heading("프로그램");
  });
});

describe("다른 탭에서 로그인한 사람이 바뀌면", () => {
  const other = { ...member, id: "0193f5a0-2222-7000-8000-000000000002", name: "김영희" };

  function PrivatePage() {
    const { data } = useQuery({
      queryKey: ["private"],
      queryFn: () => api.get<string>("/api/private"),
    });
    return (
      <>
        <PageHeading screenName="비공개">비공개</PageHeading>
        <p>{data ?? "비어 있음"}</p>
        <input aria-label="메모" />
      </>
    );
  }
  const privateRoutes: RouteObject[] = [
    {
      Component: AppShell,
      children: [
        { index: true, Component: PrivatePage },
        { Component: RequireMember, children: [{ path: "secret", Component: PrivatePage }] },
      ],
    },
  ];
  const refetchMe = (client: QueryClient) =>
    act(() => client.refetchQueries({ queryKey: ["me"] }));

  it("이전 사람의 캐시와 입력을 버린 뒤 새 사람을 보여 준다", async () => {
    let respond!: (response: Response) => void;
    stubApi({
      "GET /api/me": [signedIn, () => Response.json(other)],
      "GET /api/private": [
        () => Response.json("홍길동의 자료"),
        () => new Promise((resolve) => (respond = resolve)),
      ],
    });
    const { queryClient } = renderApp("/secret", privateRoutes);
    await screen.findByText("홍길동의 자료");
    await userEvent.type(screen.getByLabelText("메모"), "입력");
    queryClient.setQueryData(["inactive"], "홍길동의 자료");

    await refetchMe(queryClient);

    await screen.findByText("김영희");
    expect(screen.queryByText("홍길동의 자료")).not.toBeInTheDocument();
    expect(screen.getByLabelText("메모")).toHaveValue("");
    expect(queryClient.getQueryData(["inactive"])).toBeUndefined();

    respond(Response.json("김영희의 자료"));
    await screen.findByText("김영희의 자료");
  });

  it("로그아웃만 했어도 공개 화면에 남은 이전 자료를 버린다", async () => {
    stubApi({
      "GET /api/me": [signedIn, signedOut],
      "GET /api/private": [
        () => Response.json("홍길동의 자료"),
        () => Response.json("공개 자료"),
      ],
    });
    const { queryClient } = renderApp("/", privateRoutes);
    await screen.findByText("홍길동의 자료");

    await refetchMe(queryClient);

    await screen.findByText("공개 자료");
    expect(screen.queryByText("홍길동의 자료")).not.toBeInTheDocument();
  });

  it("같은 사람이면 캐시와 입력을 유지한다", async () => {
    const { calls } = stubApi({
      "GET /api/me": [signedIn],
      "GET /api/private": [() => Response.json("홍길동의 자료")],
    });
    const { queryClient } = renderApp("/secret", privateRoutes);
    await screen.findByText("홍길동의 자료");
    await userEvent.type(screen.getByLabelText("메모"), "입력");

    await refetchMe(queryClient);

    expect(screen.getByText("홍길동의 자료")).toBeInTheDocument();
    expect(screen.getByLabelText("메모")).toHaveValue("입력");
    expect(calls).toHaveLength(1);
  });
});

describe("회원 화면 보호", () => {
  it("방문자는 알림 없이 next를 붙여 로그인 화면으로 보낸다", async () => {
    stubApi();
    const { router } = renderApp("/secret?a=1", memberRoutes);

    await heading("로그인");
    expect(router.state.location.search).toBe("?next=%2Fsecret%3Fa%3D1");
    expect(screen.queryByText(/로그인이 끝났습니다/)).not.toBeInTheDocument();
  });

  it("요청이 401을 받으면 알리고, 다시 로그인하면 돌아온다", async () => {
    stubApi({
      "GET /api/me": [signedIn],
      "PUT /api/me/github-token": [signedOut],
      "POST /api/auth/login": [signedIn],
    });
    renderApp("/secret", memberRoutes);
    await heading("회원 화면");

    await userEvent.click(screen.getByRole("button", { name: "저장" }));

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    await fillAndSubmit();
    await heading("회원 화면");
  });

  it("내 정보를 다시 조회해 세션이 끝난 것을 알아도 같은 안내를 한다", async () => {
    stubApi({ "GET /api/me": [signedIn, signedOut] });
    const { queryClient, router } = renderApp("/secret", memberRoutes);
    await heading("회원 화면");

    await act(() => queryClient.refetchQueries({ queryKey: ["me"] }));

    await screen.findByText("로그인이 끝났습니다. 다시 로그인해 주세요.");
    expect(router.state.location.search).toBe("?next=%2Fsecret");
  });

  it("확인하지 못하면 로그인으로 보내지 않고 오류 화면을 보여 준다", async () => {
    stubApi({ "GET /api/me": [offline] });
    const { router } = renderApp("/secret", memberRoutes);

    await screen.findByRole(
      "heading",
      { name: "화면을 불러오지 못했습니다" },
      { timeout: 3000 },
    );
    expect(router.state.location.pathname).toBe("/secret");
  });
});
