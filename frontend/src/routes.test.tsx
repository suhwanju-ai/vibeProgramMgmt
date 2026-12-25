import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { createMemoryRouter, type RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { expect, it, vi } from "vitest";

import { ApiError } from "./api/errors";
import { CrashPage } from "./pages/CrashPage";
import { routes } from "./routes";

function renderAt(path: string, routeObjects: RouteObject[] = routes) {
  render(
    <RouterProvider
      router={createMemoryRouter(routeObjects, { initialEntries: [path] })}
    />,
  );
}

it("홈을 열면 제목을 바꾸고 초점은 옮기지 않는다", async () => {
  renderAt("/");

  expect(await screen.findByRole("heading", { level: 1 })).toHaveTextContent(
    "웹사이트, 프로그램, 앱을 한곳에서 관리하세요",
  );
  expect(document.title).toBe("홈 | 프로그램 포털");
  expect(document.body).toHaveFocus();
});

it("없는 경로는 404 화면이고, 홈으로 가면 h1로 초점이 간다", async () => {
  renderAt("/admin/users");
  expect(
    await screen.findByRole("heading", { name: "페이지를 찾을 수 없습니다" }),
  ).toBeInTheDocument();

  await userEvent.click(screen.getByRole("link", { name: "홈으로" }));

  expect(screen.getByRole("heading", { level: 1 })).toHaveFocus();
  expect(document.title).toBe("홈 | 프로그램 포털");
});

it("첫 Tab은 본문으로 건너뛰기이고 본문으로 초점을 옮긴다", async () => {
  renderAt("/");
  await screen.findByRole("heading", { level: 1 });

  await userEvent.tab();
  expect(screen.getByRole("link", { name: "본문으로 건너뛰기" })).toHaveFocus();

  await userEvent.keyboard("{Enter}");
  expect(screen.getByRole("main")).toHaveFocus();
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
  renderAt("/broken", [{ path: "*", Component: Broken, ErrorBoundary: CrashPage }]);

  expect(
    await screen.findByRole("heading", { name: "화면을 불러오지 못했습니다" }),
  ).toBeInTheDocument();
  expect(screen.getByText("0193f5a0")).toBeInTheDocument();
  expect(screen.getByRole("button", { name: "다시 시도" })).toBeInTheDocument();
  expect(screen.getByRole("link", { name: "홈으로" })).toBeInTheDocument();
});
