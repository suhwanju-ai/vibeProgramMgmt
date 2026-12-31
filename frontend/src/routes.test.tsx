import { act, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, expect, it, vi } from "vitest";

import { ApiError } from "./api/errors";
import { CrashPage } from "./pages/CrashPage";
import { member, renderApp, stubApi } from "./test-utils";

beforeEach(() => void stubApi());

it("첫 화면을 열면 제목을 바꾸고 초점은 옮기지 않는다", async () => {
  renderApp("/");

  expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
    "프로그램",
  );
  expect(document.title).toBe("프로그램 | 프로그램 포털");
  expect(document.body).toHaveFocus();
});

it("없는 경로는 404 화면이고, 홈으로 가면 h1로 초점이 간다", async () => {
  renderApp("/admin/users");
  expect(
    await screen.findByRole("heading", { name: "페이지를 찾을 수 없습니다" }),
  ).toBeInTheDocument();

  await userEvent.click(screen.getByRole("link", { name: "홈으로" }));

  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(document.title).toBe("프로그램 | 프로그램 포털");
});

it("첫 Tab은 본문으로 건너뛰기이고 본문으로 초점을 옮긴다", async () => {
  renderApp("/");
  await screen.findByRole("heading", { level: 1 });

  await userEvent.tab();
  expect(screen.getByRole("link", { name: "본문으로 건너뛰기" })).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("main")).toHaveFocus();
});

// 로그인 화면을 늦게 받으면 실패한다. 파일을 처음 받을 때만 드러나므로 이 파일의 다른 시험에서 열지 않는다.
it("로그아웃한 직후 홈에 갔다가 돌아와도 내 설정이 빈 채로 남지 않는다", async () => {
  stubApi({
    "GET /api/me": [() => Response.json(member)],
    "POST /api/auth/logout": [() => new Response(null, { status: 204 })],
  });
  const { queryClient, router } = renderApp("/my/settings");
  await screen.findByRole("heading", { level: 1, name: "내 설정" });

  await userEvent.click(screen.getAllByRole("button", { name: "로그아웃" })[0]!);
  // 로그아웃하면 첫 화면으로 간다. 뒤로 가면 회원 화면은 로그인을 요구한다.
  await screen.findByText("로그아웃했습니다.");
  expect(queryClient.getQueryData(["me"])).toBeNull();
  await act(() => router.navigate(-1));

  expect(
    await screen.findByRole("heading", { level: 1, name: "로그인" }),
  ).toBeInTheDocument();
});

it("화면이 멈추면 오류 화면과 오류 번호를 보여 준다", async () => {
  vi.spyOn(console, "error").mockImplementation(() => {});
  function Broken(): never {
    throw new ApiError({
      status: 500,
      code: "INTERNAL_ERROR",
      message: "서버에서 문제가 생겼습니다. 잠시 뒤 다시 시도해 주세요.",
      requestId: "0193f5a0",
    });
  }
  renderApp("/broken", [{ path: "*", Component: Broken, ErrorBoundary: CrashPage }]);

  expect(
    await screen.findByRole("heading", { name: "화면을 불러오지 못했습니다" }),
  ).toBeInTheDocument();
  expect(screen.getByText("0193f5a0")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "홈으로" })).toBeInTheDocument();
});
