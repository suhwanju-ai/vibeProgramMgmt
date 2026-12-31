import { describe, expect, it } from "vitest";

import { visiblePages } from "../../components/Pagination";
import { addTag, noConditions, parseConditions, programsPath, toSearch } from "./conditions";

const CATEGORY = "0193f5a0-3333-7000-8000-000000000001";
const parse = (search: string) => parseConditions(new URLSearchParams(search));

describe("주소의 조건", () => {
  it("읽은 조건을 다시 쓰면 같고, API와 같은 이름을 쓴다", () => {
    const search =
      `?q=${encodeURIComponent("50% & _")}&type=app&status=operating&category_id=${CATEGORY}` +
      `&tag=${encodeURIComponent("사진")}&tag=C%2B%2B&sort=name&page=3`;
    const conditions = parse(search);
    expect(conditions).toEqual({
      q: "50% & _",
      type: "app",
      status: "operating",
      visibility: "",
      category_id: CATEGORY,
      owner_id: "",
      attention: "",
      tags: ["사진", "C++"],
      sort: "name",
      page: 3,
    });
    expect(parse(toSearch(conditions))).toEqual(conditions);
  });

  it("공개 범위는 내 프로그램에서만 읽는다", () => {
    const params = new URLSearchParams("?type=app&visibility=members&page=2");
    expect(parseConditions(params).visibility).toBe("");
    const mine = parseConditions(params, "mine");
    expect(programsPath(mine, "mine")).toBe("/my/programs?type=app&visibility=members&page=2");
    expect(parseConditions(new URLSearchParams("visibility=all"), "mine")).toEqual(noConditions);
  });

  it("등록자는 프로그램 관리에서만 읽고, 형식이 틀리면 버린다", () => {
    const params = new URLSearchParams(`?owner_id=${CATEGORY.toUpperCase()}`);
    expect(parseConditions(params).owner_id).toBe("");
    expect(parseConditions(params, "mine").owner_id).toBe("");
    const admin = parseConditions(params, "admin");
    expect(programsPath(admin, "admin")).toBe(`/admin/programs?owner_id=${CATEGORY}`);
    expect(parseConditions(new URLSearchParams("owner_id=abc"), "admin")).toEqual(noConditions);
  });

  it.each([
    ["repository_changed", ["mine"]],
    ["site_down", ["mine", "admin"]],
    ["site_blocked", ["admin"]],
    ["x", []],
  ])("알림 조건 %s는 %j에서만 읽는다", (attention, scopes) => {
    const params = new URLSearchParams({ attention });
    for (const scope of ["all", "mine", "admin"] as const) {
      const conditions = parseConditions(params, scope);
      const search = scopes.includes(scope) ? `?attention=${attention}` : "";
      expect(toSearch(conditions)).toBe(search);
    }
  });

  it("기본값은 쓰지 않는다", () => {
    expect(toSearch(noConditions)).toBe("");
    expect(toSearch(parse("?sort=updated&page=1&q=&type="))).toBe("");
  });

  it.each([
    "type=abc",
    "type=toString",
    "status=public",
    "category_id=abc",
    "sort=size",
    "page=0",
    "page=-1",
    "page=1.5",
    "page=99999999999999999999",
    `q=${"가".repeat(101)}`,
    "tag=a%00b",
    "tag=%E2%9D%A4%EF%B8%8F",
    `tag=${"가".repeat(31)}`,
    "tag=%20",
  ])("%s는 뺀다", (wrong) => {
    expect(parse(wrong)).toEqual(noConditions);
  });

  it("틀린 값이 있어도 나머지는 남긴다", () => {
    expect(parse("type=abc&tag=%00&tag=a&status=stopped&page=0")).toEqual({
      ...noConditions,
      status: "stopped",
      tags: ["a"],
    });
  });

  it("대문자로 쓴 분류 ID를 API의 표기로 맞춘다", () => {
    const id = "0193f5a0-3333-7000-8000-00000000abcd";
    expect(parse(`category_id=${id.toUpperCase()}`).category_id).toBe(id);
  });

  it("자모가 나뉜 글자를 합치고, 겹치는 태그와 10개를 넘는 태그를 뺀다", () => {
    expect(parse(`q=${encodeURIComponent(" 한글 ".normalize("NFD"))}`).q).toBe("한글");
    expect(parse("tag=React&tag=react").tags).toEqual(["React"]);
    const many = Array.from({ length: 12 }, (_, index) => `tag=t${index}`).join("&");
    expect(parse(many).tags).toHaveLength(10);
  });
});

it("태그를 더하지 못하는 이유를 준다", () => {
  const ten = Array.from({ length: 10 }, (_, index) => `t${index}`);
  expect(addTag(ten, "T3")).toEqual({ tags: ten });
  expect(addTag(ten, "새 태그")).toEqual({ problem: "태그는 10개까지 고를 수 있습니다." });
  expect(addTag([], "가".repeat(31))).toEqual({ problem: "30자까지 입력할 수 있습니다." });
});

it.each([
  [1, 4, [1, 2, 3, 4]],
  [1, 5, [1, 2, null, 5]],
  [2, 4, [1, 2, 3, 4]],
  [4, 9, [1, 2, 3, 4, 5, null, 9]],
  [5, 9, [1, null, 4, 5, 6, null, 9]],
  [6, 9, [1, null, 5, 6, 7, 8, 9]],
])("%i / %i쪽의 번호", (page, count, expected) => {
  expect(visiblePages(page, count)).toEqual(expected);
});
