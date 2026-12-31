import { describe, expect, it } from "vitest";

import { changesFor, parseFeedbackConditions, toFeedbackSearch } from "./feedback";
import { shorten } from "./shorten";

const ID = "0193f5a0-2222-7000-8000-000000000001";
const parse = (search: string, isAdmin = false) =>
  toFeedbackSearch(parseFeedbackConditions(new URLSearchParams(search), isAdmin));

describe("의견함의 조건", () => {
  it("기본값과 틀린 값은 뺀다", () => {
    expect(parse("box=received&page=1")).toBe("");
    expect(parse("box=x&status=closed&kind=bug&program_id=1&page=0")).toBe("");
    const full = `?box=sent&status=in_progress&kind=opinion&program_id=${ID}&page=2`;
    expect(parse(full)).toBe(full);
  });

  it("전체는 관리자에게만 있다", () => {
    expect(parse("box=all")).toBe("");
    expect(parse("box=all", true)).toBe("?box=all");
  });
});

describe("긴 글", () => {
  it("300자와 6줄까지는 그대로 둔다", () => {
    expect(shorten("가".repeat(300))).toBeUndefined();
    expect(shorten("1\n2\n3\n4\n5\n6")).toBeUndefined();
  });

  it("넘으면 앞부분만 남기고 글자를 쪼개지 않는다", () => {
    expect(shorten("가".repeat(301))).toBe(`${"가".repeat(300)}…`);
    expect(shorten("1\n2\n3\n4\n5\n6\n7")).toBe("1\n2\n3\n4\n5\n6…");
    expect(shorten("😀".repeat(301))).toBe(`${"😀".repeat(300)}…`);
  });
});

describe("바뀐 항목", () => {
  const base = { status: "open", reply: "답변" } as const;

  it("달라진 것만 담는다", () => {
    expect(changesFor(base, { status: "open", reply: " 답변 \r\n" })).toEqual({});
    expect(changesFor(base, { status: "done", reply: "답변" })).toEqual({ status: "done" });
    expect(changesFor(base, { status: "open", reply: "가\r\n나" })).toEqual({ reply: "가\n나" });
  });

  it("공백뿐인 답변은 지운다", () => {
    expect(changesFor(base, { status: "open", reply: " \n " })).toEqual({ reply: null });
    expect(changesFor({ ...base, reply: null }, { status: "open", reply: "  " })).toEqual({});
  });
});
