import { describe, expect, it } from "vitest";

import { ApiError, invalidResponseError, networkError } from "../../api/errors";
import { member, program } from "../../test-utils";
import { checkFiles, describeFailure, formatBytes, inUploadOrder } from "./file-rules";
import type { FileKind, ProgramFile } from "./program";

const MB = 1024 ** 2;
function pick(kind: FileKind, name: string, size = 10) {
  const file = new File([], name);
  Object.defineProperty(file, "size", { value: size });
  return { key: 0, kind, file };
}
const stored = (kind: FileKind, id: string): ProgramFile => ({
  id,
  kind,
  original_name: null,
  size: 1,
  sha256: "",
  created_at: program.created_at,
});
const context = { storage: member.storage, isOwner: true, files: program };
const reasons = (picks: ReturnType<typeof pick>[], overrides = {}) =>
  checkFiles(picks, { ...context, ...overrides }).map((problem) => problem?.reason);

describe("formatBytes", () => {
  it.each([
    [0, "0KB"],
    [512, "0.5KB"],
    [10_485_760, "10MB"],
    [1_503_238_554, "1.4GB"],
    [1024 ** 2 - 1, "1MB"],
    [2 * 1024 ** 3, "2GB"],
    [3000 * 1024 ** 3, "3,000GB"],
  ])("%d바이트는 %s", (bytes, text) => {
    expect(formatBytes(bytes)).toBe(text);
  });
});

describe("checkFiles", () => {
  it("확장자는 대소문자를 가리지 않고 종류마다 다르다", () => {
    expect(
      reasons([
        pick("icon", "a.PNG"),
        pick("screenshot", "a.webp"),
        pick("installer", "My.AppImage"),
        pick("installer", "a.tar.gz"),
      ]),
    ).toEqual([undefined, undefined, undefined, undefined]);
    const wrong = "올릴 수 없는 파일 형식입니다.";
    expect(
      reasons([
        pick("icon", "a.svg"),
        pick("screenshot", "a.exe"),
        pick("installer", "a.png"),
        pick("installer", "a.gz"),
        pick("installer", "zip"),
      ]),
    ).toEqual([wrong, wrong, wrong, wrong, wrong]);
  });

  it("빈 파일과, 서버가 알려 준 한도를 넘는 파일을 거른다", () => {
    expect(
      reasons([
        pick("icon", "a.png", 0),
        pick("icon", "a.png", 10 * MB),
        pick("icon", "a.png", 10 * MB + 1),
        pick("installer", "a.zip", 500 * MB + 1),
      ]),
    ).toEqual([
      "빈 파일은 올릴 수 없습니다.",
      undefined,
      "파일이 너무 큽니다. 최대 10MB까지 올릴 수 있습니다.",
      "파일이 너무 큽니다. 최대 500MB까지 올릴 수 있습니다.",
    ]);
  });

  it("이미 올린 것과 함께 10개까지 세고, 걸린 파일은 세지 않는다", () => {
    const screenshots = Array.from({ length: 9 }, (_, i) => stored("screenshot", `${i}`));
    expect(
      reasons(
        [pick("screenshot", "x.txt"), pick("screenshot", "a.png"), pick("screenshot", "b.png")],
        { files: { ...program, screenshots } },
      ),
    ).toEqual([
      "올릴 수 없는 파일 형식입니다.",
      undefined,
      "스크린샷은 10장까지 올릴 수 있습니다.",
    ]);
  });

  it("설치 파일은 남은 용량까지만 받고, 이미지와 남의 프로그램은 검사하지 않는다", () => {
    const storage = { ...member.storage, used_bytes: 100 * MB, quota_bytes: 220 * MB };
    const picks = [
      pick("installer", "a.zip", 100 * MB),
      pick("installer", "b.zip", 50 * MB),
      pick("installer", "c.zip", 20 * MB),
      pick("screenshot", "a.png", 10 * MB),
    ];
    const short = "저장 공간이 부족합니다. 남은 공간은 20MB입니다.";
    expect(reasons(picks, { storage })).toEqual([undefined, short, undefined, undefined]);
    expect(reasons(picks, { storage, isOwner: false })).toEqual(Array(4).fill(undefined));
    // 관리자가 한도를 줄이면 쓴 용량이 더 클 수 있다.
    expect(
      reasons([pick("installer", "a.zip")], { storage: { ...storage, quota_bytes: 0 } }),
    ).toEqual(["저장 공간이 부족합니다. 남은 공간은 0KB입니다."]);
  });
});

it("아이콘, 스크린샷, 설치 파일 순으로 올린다", () => {
  const picks = [pick("installer", "1"), pick("screenshot", "2"), pick("icon", "3"), pick("screenshot", "4")];
  expect(inUploadOrder(picks).map(({ file }) => file.name)).toEqual(["3", "2", "4", "1"]);
});

describe("describeFailure", () => {
  const failure = (status: number, code: string, fields = {}) =>
    describeFailure(new ApiError({ status, code, message: "문구", fields, requestId: "req-1" }));

  it.each([
    [413, "FILE_TOO_LARGE", false, "none"],
    [415, "FILE_TYPE_NOT_ALLOWED", false, "none"],
    [409, "FILE_COUNT_EXCEEDED", true, "same-kind"],
    [403, "FORBIDDEN", true, "all"],
  ])("%d %s", (status, code, retryable, stops) => {
    expect(failure(status, code)).toEqual({ reason: "문구", retryable, stops });
  });

  it("저장 공간이 모자란 것은 따로 표시한다", () => {
    expect(failure(413, "QUOTA_EXCEEDED")).toEqual({
      reason: "문구",
      retryable: true,
      overQuota: true,
      stops: "none",
    });
  });

  it("입력 오류는 입력란의 문구를 쓴다", () => {
    expect(failure(422, "VALIDATION_ERROR", { file: "빈 파일" })).toEqual({
      reason: "빈 파일",
      retryable: false,
      stops: "none",
    });
  });

  it("결과를 모르면 모두 멈추고, 서버 오류면 번호를 보여 준다", () => {
    const reason = "올리지 못했습니다. 인터넷 연결과 파일을 확인하고 다시 시도해 주세요.";
    const unknown = { reason, retryable: true, stops: "all" };
    expect(describeFailure(networkError(undefined))).toEqual(unknown);
    expect(describeFailure(invalidResponseError(413))).toEqual(unknown);
    expect(failure(500, "INTERNAL_ERROR").reason).toBe(`${reason} (오류 번호 req-1)`);
  });
});
