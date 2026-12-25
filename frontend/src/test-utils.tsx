import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, type RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { vi } from "vitest";

import { createQueryClient } from "./api/query-client";
import type { Me } from "./features/auth/session";
import type { Program } from "./features/programs/program";
import { routes } from "./routes";

export const member: Me = {
  id: "0193f5a0-1111-7000-8000-000000000001",
  email: "user@example.com",
  name: "홍길동",
  role: "member",
  created_at: "2026-12-25T09:15:30.123Z",
  github_token: { registered: false, last4: null, updated_at: null },
};

export const program: Program = {
  id: "0193f5a0-2222-7000-8000-000000000001",
  name: "MyTool",
  type: "local",
  summary: "사진을 날짜별로 정리하는 도구",
  status: "operating",
  visibility: "private",
  owner: { name: "홍길동" },
  category: null,
  tags: ["사진", "정리"],
  description: "",
  features: ["날짜별 폴더 만들기"],
  usage_guide: "",
  install_guide: "압축을 풀고 실행합니다.",
  tech_stack: ["Python"],
  version: "1.2.0",
  website_url: null,
  download_url: null,
  store_urls: { google_play: null, app_store: null, other: null },
  supported_os: ["windows", "macos"],
  github_url: null,
  icon: null,
  screenshots: [],
  installers: [],
  can_edit: true,
  is_owner: true,
  created_at: "2026-12-25T09:15:30.123Z",
  updated_at: "2026-12-25T10:00:00.000Z",
};

export function errorResponse(status: number, code: string, fields = {}, headers = {}) {
  return Response.json(
    { error: { code, message: `${code} 문구`, fields, request_id: "req-1" } },
    { status, headers },
  );
}

type Answer = () => Response | Promise<Response>;

/**
 * `"POST /api/auth/login": [답, 답]`처럼 요청마다 차례로 답한다. 마지막 답은 되풀이한다.
 * `GET /api/me`를 정하지 않으면 방문자다. `calls`에는 `GET /api/me`를 뺀 요청이 쌓인다.
 */
export function stubApi(answers: Record<string, Answer[]> = {}) {
  const all: Record<string, Answer[]> = {
    "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")],
    ...answers,
  };
  const calls: [path: string, init: RequestInit | undefined][] = [];
  const counts: Record<string, number> = {};

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const key = `${init?.method} ${path}`;
    if (key !== "GET /api/me") calls.push([path, init]);
    const count = counts[key] ?? 0;
    counts[key] = count + 1;
    const answer = all[key]?.[count] ?? all[key]?.at(-1);
    if (!answer) throw new Error(`정하지 않은 요청입니다: ${key}`);
    return answer();
  });
  return { calls, counts };
}

/** StrictMode는 첫 조회를 두 번 보내 요청 수를 셀 수 없으므로 쓰지 않는다. */
export function renderApp(path: string, routeObjects: RouteObject[] = routes) {
  const queryClient = createQueryClient();
  const router = createMemoryRouter(routeObjects, { initialEntries: [path] });
  render(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { queryClient, router };
}
