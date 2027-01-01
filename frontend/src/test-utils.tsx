import { QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";
import { createMemoryRouter, type RouteObject } from "react-router";
import { RouterProvider } from "react-router/dom";
import { vi } from "vitest";

import { createQueryClient } from "./api/query-client";
import type { Me } from "./features/auth/session";
import type { Program, ProgramItem, ProgramList } from "./features/programs/program";
import { routes } from "./routes";

export const member: Me = {
  id: "0193f5a0-1111-7000-8000-000000000001",
  email: "user@example.com",
  name: "홍길동",
  role: "member",
  created_at: "2026-12-25T09:15:30.123Z",
  github_token: { registered: false, last4: null, updated_at: null, allow_background_check: false },
  storage: {
    used_bytes: 0,
    quota_bytes: 2 * 1024 ** 3,
    max_image_bytes: 10 * 1024 ** 2,
    max_installer_bytes: 500 * 1024 ** 2,
  },
  imports: { remaining_today: 19, daily_limit: 20 },
};

export const program: Program = {
  id: "0193f5a0-2222-7000-8000-000000000001",
  name: "MyTool",
  type: "local",
  summary: "사진을 날짜별로 정리하는 도구",
  status: "operating",
  visibility: "private",
  owner: { name: "홍길동", suspended: false },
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
  version_count: 0,
  previous_installer_count: 0,
  next_removed_version: null,
  repository_check: null,
  site_check: null,
  can_edit: true,
  is_owner: true,
  is_favorite: false,
  // 서버는 소유자와 관리자에게만 값을 준다. 통계를 보는 시험에서만 넣는다.
  stats: null,
  created_at: "2026-12-25T09:15:30.123Z",
  updated_at: "2026-12-25T10:00:00.000Z",
};

/** 상세와 같은 프로그램의 목록 항목 */
export const programItem: ProgramItem = {
  id: program.id,
  name: program.name,
  type: program.type,
  summary: program.summary,
  status: program.status,
  visibility: program.visibility,
  owner: program.owner,
  category: null,
  tags: program.tags,
  icon_id: null,
  alerts: null,
  can_edit: true,
  is_favorite: false,
  stats: null,
  updated_at: program.updated_at,
};

export function listResponse(items: ProgramItem[], overrides: Partial<ProgramList> = {}) {
  return Response.json({ items, total: items.length, page: 1, size: 24, ...overrides });
}

export function errorResponse(status: number, code: string, fields = {}, headers = {}) {
  return Response.json(
    { error: { code, message: `${code} 문구`, fields, request_id: "req-1" } },
    { status, headers },
  );
}

/** 개수만 세는 조회(`size=1`)와, 설정 화면 밖에서 요약에만 쓰는 연동 설정 */
const summaryRequest =
  /^GET \/api\/(programs\?((type|attention)=\w+&|owner_id=[\w-]+&|category_id=[\w-]+&)?size=1|admin\/users\?(status=pending&)?size=1|admin\/integrations)$/;
/** 메뉴의 새 의견 수와, 상세의 의견 패널이 부르는 수와 최근 의견 */
const feedbackSummaryRequest = /^GET \/api\/feedback\?.*size=[13]$/;
/** 메뉴의 확인할 일 수 */
const alertsRequest = "GET /api/me/alerts";
/** 상세를 열 때마다 보내는 조회 알림 */
const viewRequest = /^POST \/api\/programs\/[\w-]+\/views$/;
const noSummary = () =>
  Response.json({
    items: [],
    total: 0,
    page: 1,
    size: 1,
    changed_repositories: 0,
    down_sites: 0,
    modeldock: { base_url: null, model: null },
  });

type Answer = () => Response | Promise<Response>;

/**
 * `"POST /api/auth/login": [답, 답]`처럼 요청마다 차례로 답한다. 마지막 답은 되풀이한다.
 * `GET /api/me`를 정하지 않으면 방문자이고, 프로그램 목록과 분류는 비어 있다. `calls`에는 `GET /api/me`를 뺀 요청이 쌓인다.
 * 화면 위의 요약과 표의 개수를 세는 조회는 정하지 않으면 0개로 답하고 `calls`에 넣지 않는다. `counts`에는 있다.
 * 메뉴와 상세의 의견 요약, 메뉴의 확인할 일도 같다.
 * 상세의 조회 알림도 정하지 않으면 `204`로 답하고 `calls`에 넣지 않는다.
 */
export function stubApi(answers: Record<string, Answer[]> = {}) {
  const all: Record<string, Answer[]> = {
    "GET /api/me": [() => errorResponse(401, "UNAUTHENTICATED")],
    "GET /api/programs": [() => listResponse([])],
    "GET /api/me/programs": [() => listResponse([])],
    "GET /api/categories": [() => Response.json({ items: [] })],
    ...answers,
  };
  const calls: [path: string, init: RequestInit | undefined][] = [];
  const counts: Record<string, number> = {};

  vi.stubGlobal("fetch", async (path: string, init?: RequestInit) => {
    const key = `${init?.method} ${path}`;
    const isSummary =
      !all[key] &&
      (summaryRequest.test(key) || feedbackSummaryRequest.test(key) || key === alertsRequest);
    const isView = !all[key] && viewRequest.test(key);
    if (key !== "GET /api/me" && !isSummary && !isView) calls.push([path, init]);
    const count = counts[key] ?? 0;
    counts[key] = count + 1;
    const answer = all[key]?.[count] ?? all[key]?.at(-1);
    if (isSummary) return noSummary();
    if (isView) return new Response(null, { status: 204 });
    if (!answer) throw new Error(`정하지 않은 요청입니다: ${key}`);
    return answer();
  });
  return { calls, counts };
}

/**
 * 늦게 받는 화면을 미리 받는다. 처음 받는 시간은 부하에 따라 달라 `findBy`의 제한을 넘길 수 있는데,
 * 시험하려는 것은 받은 뒤의 동작이다. `beforeAll`에서 부른다.
 */
export async function preloadPages(routeObjects: RouteObject[] = routes) {
  await Promise.all(
    routeObjects.flatMap(({ lazy, children }) => [
      typeof lazy === "function" ? lazy() : undefined,
      children && preloadPages(children),
    ]),
  );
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

/** 올리기 요청 하나. 시험이 진행률과 답을 정한다. */
export class FakeUpload {
  method = "";
  url = "";
  body: unknown;
  headers: Record<string, string> = {};
  aborted = false;
  status = 0;
  responseText = "";
  upload: { onprogress?: (event: { loaded: number }) => void; onload?: () => void } = {};
  onload?: () => void;
  onerror?: () => void;
  onabort?: () => void;
  onloadend?: () => void;

  open(method: string, url: string) {
    this.method = method;
    this.url = url;
  }
  setRequestHeader(name: string, value: string) {
    this.headers[name] = value;
  }
  getResponseHeader() {
    return null;
  }
  send(body: unknown) {
    this.body = body;
  }
  abort() {
    this.aborted = true;
    this.onabort?.();
    this.onloadend?.();
  }
  progress(loaded: number) {
    this.upload.onprogress?.({ loaded });
  }
  answer(status: number, body: unknown) {
    this.upload.onload?.();
    this.status = status;
    this.responseText = typeof body === "string" ? body : JSON.stringify(body);
    this.onload?.();
    this.onloadend?.();
  }
  disconnect() {
    this.onerror?.();
    this.onloadend?.();
  }
}

/** 화면이 보낸 올리기 요청이 차례로 쌓인다. */
export function stubUploads(): FakeUpload[] {
  const sent: FakeUpload[] = [];
  vi.stubGlobal(
    "XMLHttpRequest",
    class extends FakeUpload {
      override send(body: unknown) {
        super.send(body);
        sent.push(this);
      }
    },
  );
  return sent;
}

/** 창의 너비를 정한다. 돌려준 함수로 바꾼다. 정하지 않으면 768px 이상이다(test-setup). */
export function stubWidth(initiallyWide: boolean) {
  let wide = initiallyWide;
  const changes = new EventTarget();
  vi.stubGlobal("matchMedia", () => ({
    get matches() {
      return wide;
    },
    addEventListener: changes.addEventListener.bind(changes),
    removeEventListener: changes.removeEventListener.bind(changes),
  }));
  return (next: boolean) => {
    wide = next;
    changes.dispatchEvent(new Event("change"));
  };
}
