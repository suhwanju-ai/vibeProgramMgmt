import { screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeAll, describe, expect, it } from "vitest";

import type { Me } from "../features/auth/session";
import {
  errorResponse,
  listResponse,
  member,
  preloadPages,
  program,
  renderApp,
  stubApi,
} from "../test-utils";

beforeAll(() => preloadPages());

const total = (count: number) => [() => listResponse([], { total: count, size: 1 })];
const me = (overrides: Partial<Me> = {}) => [() => Response.json({ ...member, ...overrides })];
const admin: Partial<Me> = {
  role: "admin",
  imports: { remaining_today: null, daily_limit: null },
};
const heading = (name: string) => screen.findByRole("heading", { level: 1, name });

/** 요약 카드의 이름과 값 */
async function stats(region: string) {
  const list = within(await screen.findByRole("region", { name: region }));
  return () =>
    list
      .getAllByRole("term")
      .map((term) => [term.textContent, term.nextElementSibling!.textContent]);
}

describe("프로그램 수", () => {
  const counts = {
    "GET /api/programs?size=1": total(1234),
    "GET /api/programs?type=website&size=1": total(1000),
    "GET /api/programs?type=local&size=1": total(200),
    "GET /api/programs?type=app&size=1": total(34),
  };

  it("목록 API가 센 수를 종류별로 보여 준다", async () => {
    stubApi({ "GET /api/me": me(), ...counts });
    renderApp("/");
    const read = await stats("프로그램 수");
    expect(await screen.findByText("1,234")).toBeInTheDocument();
    expect(read()).toEqual([
      ["등록된 프로그램", "1,234개"],
      ["웹사이트", "1,000개"],
      ["로컬 프로그램", "200개"],
      ["앱", "34개"],
    ]);
  });

  it("방문자에게는 공개된 수라고 말한다", async () => {
    stubApi(counts);
    renderApp("/");
    const read = await stats("프로그램 수");
    await screen.findByText("1,234");
    expect(read()[0]).toEqual(["공개된 프로그램", "1,234개"]);
  });

  it("받지 못한 수는 지어내지 않고, 목록은 그대로 쓴다", async () => {
    stubApi({
      "GET /api/me": me(),
      ...counts,
      "GET /api/programs?type=app&size=1": [() => errorResponse(422, "VALIDATION_ERROR")],
    });
    renderApp("/");
    const read = await stats("프로그램 수");
    await screen.findByText("확인하지 못했습니다");
    expect(read()[3]).toEqual(["앱", "–확인하지 못했습니다"]);
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    expect(await screen.findByText("아직 등록된 프로그램이 없습니다.")).toBeInTheDocument();
  });
});

describe("사이드바의 사용량", () => {
  it("오늘 쓴 자동 정리 횟수와 파일 용량을 보여 준다", async () => {
    const storage = { ...member.storage, used_bytes: 640 * 1024 ** 2 };
    stubApi({ "GET /api/me": me({ storage, imports: { remaining_today: 12, daily_limit: 20 } }) });
    renderApp("/");
    const usage = await screen.findByRole("region", { name: "내 사용량" });
    expect(usage).toHaveTextContent("오늘 자동 정리8 / 20");
    expect(usage).toHaveTextContent(/파일 용량640 ?MB \/ 2 ?GB/);
  });

  it("횟수 제한이 없는 관리자에게는 숫자를 쓰지 않는다", async () => {
    stubApi({ "GET /api/me": me(admin) });
    renderApp("/");
    const usage = await screen.findByRole("region", { name: "내 사용량" });
    expect(usage).toHaveTextContent("오늘 자동 정리 제한 없음");
  });
});

describe("관리자 화면의 머리", () => {
  it("요약은 저장된 값만 말하고, 탭으로 옮긴다", async () => {
    stubApi({
      "GET /api/me": me(admin),
      "GET /api/admin/users": [() => listResponse([])],
      "GET /api/admin/users?status=pending&size=1": total(4),
      "GET /api/admin/users?size=1": total(86),
      "GET /api/programs?size=1": total(128),
      "GET /api/admin/integrations": [
        () => Response.json({ modeldock: { base_url: "https://m.example", model: "m" } }),
      ],
    });
    renderApp("/admin/members");
    await heading("회원 관리");
    const read = await stats("운영 현황");
    await screen.findByText("설정됨");
    await screen.findByText("128");
    expect(read()).toEqual([
      ["승인 대기 회원", "4명"],
      ["전체 회원", "86명"],
      ["전체 프로그램", "128개"],
      ["ModelDock 설정", "설정됨"],
    ]);

    const tabs = () => within(screen.getByRole("navigation", { name: "운영 관리 탭" }));
    expect(tabs().getByRole("link", { current: "page" })).toHaveTextContent("회원 관리");
    await userEvent.click(tabs().getByRole("link", { name: "분류" }));
    expect(await heading("분류 관리")).toHaveFocus();
    expect(tabs().getByRole("link", { current: "page" })).toHaveTextContent("분류");
  });
});

describe("등록 전 확인", () => {
  const checks = (name: string) =>
    within(screen.getByRole("region", { name }))
      .getAllByRole("listitem")
      .map((item) => item.textContent);

  it("입력한 만큼만 끝난 것으로 말한다", async () => {
    stubApi({ "GET /api/me": me() });
    renderApp("/programs/new");
    await heading("프로그램 등록");
    expect(checks("등록 전 확인")).toEqual([
      "이름과 종류를 입력해 주세요",
      "한 줄 소개를 작성해 주세요",
      "상태를 선택해 주세요",
      "공개 범위를 선택했어요",
    ]);
    await userEvent.type(screen.getByRole("textbox", { name: "이름 필수" }), "도구");
    await userEvent.type(screen.getByRole("textbox", { name: "한 줄 소개 필수" }), " ");
    expect(checks("등록 전 확인").slice(0, 2)).toEqual([
      "이름과 종류를 입력해 주세요",
      "한 줄 소개를 작성해 주세요",
    ]);
    await userEvent.click(screen.getByRole("radio", { name: "웹사이트" }));
    expect(checks("등록 전 확인")).toEqual([
      "이름과 종류를 입력했어요",
      "한 줄 소개를 작성해 주세요",
      "상태를 선택해 주세요",
      "공개 범위를 선택했어요",
      "접속 주소를 입력해 주세요",
    ]);
  });

  it("수정 화면에서는 저장된 값으로 시작한다", async () => {
    stubApi({
      "GET /api/me": me(),
      [`GET /api/programs/${program.id}`]: [() => Response.json(program)],
    });
    renderApp(`/programs/${program.id}/edit`);
    await heading("프로그램 수정");
    expect(checks("저장 전 확인")).toEqual([
      "이름과 종류를 입력했어요",
      "한 줄 소개를 작성했어요",
      "상태를 선택했어요",
      "공개 범위를 선택했어요",
    ]);
  });
});
