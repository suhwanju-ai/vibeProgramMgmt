import { describe, expect, it } from "vitest";

import {
  comparableAddress,
  isLimitsEdited,
  limitSchema,
  modelDockSchema,
  type ModelDockSettings,
  type ModelDockValues,
  rebaseModelDock,
  toLimitInput,
  toLimitValues,
  toModelDockInput,
  toModelDockValues,
} from "./integrations";

const GB = 1024 ** 3;
const saved: ModelDockSettings = {
  base_url: "https://modeldock.example.com",
  model: "my-model",
  timeout_seconds: 120,
  max_input_chars: 24_000,
  api_key: { registered: true, last4: "91c2", updated_at: "2026-12-26T01:00:00.000Z" },
};
const fresh: ModelDockSettings = {
  ...saved,
  base_url: null,
  model: null,
  api_key: { registered: false, last4: null, updated_at: null },
};

describe("주소 비교", () => {
  it.each([
    " https://modeldock.example.com ",
    "HTTPS://ModelDock.Example.com/",
    "https://modeldock.example.com/v1",
    "https://modeldock.example.com/v1/",
    "https://modeldock.example.com:443",
  ])("%s는 저장된 주소와 같다", (address) => {
    expect(comparableAddress(address)).toBe(saved.base_url);
  });

  it.each([
    "http://modeldock.example.com",
    "https://modeldock.example.com:8443",
    "https://modeldock.example.com:80",
    "https://modeldock.example.com/other",
    "https://modeldock.example.com.evil.test",
    "https://modeldock.example.co",
    "",
  ])("%s는 다르다", (address) => {
    expect(comparableAddress(address)).not.toBe(saved.base_url);
  });

  it("경로의 대소문자는 구분한다", () => {
    expect(comparableAddress("https://A.test/Path")).toBe("https://a.test/Path");
  });
});

describe("ModelDock 입력 검사", () => {
  const check = (change: Partial<ModelDockValues>, settings = saved) =>
    Object.fromEntries(
      modelDockSchema(settings)
        .safeParse({ ...toModelDockValues(settings), ...change })
        .error?.issues.map(({ path, message }) => [path.join("."), message]) ?? [],
    );
  const TIMEOUT = "10~600 사이의 정수를 입력해 주세요.";
  const LENGTH = "2,000~200,000 사이의 정수를 입력해 주세요.";

  it("저장된 값과 처음 값은 통과한다", () => {
    expect(check({})).toEqual({});
    expect(check({}, fresh)).toEqual({});
  });

  it("숫자의 범위와 형식을 계약의 문구로 알린다", () => {
    for (const timeout_seconds of ["", "9", "601", "12.5", "-10", "1e2", "초"]) {
      expect(check({ timeout_seconds })).toEqual({ timeout_seconds: TIMEOUT });
    }
    for (const timeout_seconds of ["10", " 600 "]) {
      expect(check({ timeout_seconds })).toEqual({});
    }
    expect(check({ max_input_chars: "1,999" })).toEqual({ max_input_chars: LENGTH });
    expect(check({ max_input_chars: "200,000" })).toEqual({});
  });

  it("새 키는 비우거나 공백을 넣을 수 없다", () => {
    const wrong = "API 키 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요.";
    expect(check({ key_mode: "new" })).toEqual({ api_key: "API 키를 입력해 주세요." });
    expect(check({ key_mode: "new", api_key: "a b" })).toEqual({ api_key: wrong });
    expect(check({ key_mode: "new", api_key: "가나다" })).toEqual({ api_key: wrong });
    expect(check({ key_mode: "new", api_key: "a".repeat(513) })).toEqual({ api_key: wrong });
    expect(check({ key_mode: "new", api_key: ` ${"a".repeat(512)} ` })).toEqual({});
    expect(check({ key_mode: "none", api_key: "a b" })).toEqual({});
  });

  it("숫자가 틀렸어도 키의 오류를 함께 알린다", () => {
    expect(check({ timeout_seconds: "", key_mode: "new" })).toEqual({
      timeout_seconds: TIMEOUT,
      api_key: "API 키를 입력해 주세요.",
    });
  });

  it("주소를 비우면 연결 해제이지만, 처음부터 없던 주소로 키만 저장할 수는 없다", () => {
    expect(check({ base_url: "", key_mode: "new" })).toEqual({});
    expect(check({ key_mode: "new", api_key: "key" }, fresh)).toEqual({
      base_url: "ModelDock 주소를 입력해 주세요.",
    });
  });

  it("모델 이름은 200자까지다", () => {
    expect(check({ model: "m".repeat(200) })).toEqual({});
    expect(check({ model: "m".repeat(201) })).toEqual({
      model: "200자까지 입력할 수 있습니다.",
    });
  });
});

describe("ModelDock에 보내는 값", () => {
  const input = (change: Partial<ModelDockValues>) =>
    toModelDockInput(saved, { ...toModelDockValues(saved), ...change });

  it("저장된 키를 쓰면 api_key를 보내지 않는다", () => {
    expect(input({ max_input_chars: "17,000" })).toEqual({
      base_url: saved.base_url,
      model: "my-model",
      timeout_seconds: 120,
      max_input_chars: 17_000,
    });
  });

  it("새 키, 키 없이, 주소 비우기", () => {
    expect(input({ key_mode: "new", api_key: " new-key " })).toHaveProperty("api_key", "new-key");
    expect(input({ key_mode: "none", api_key: "친 키" })).toHaveProperty("api_key", null);
    expect(input({ base_url: " ", key_mode: "new", api_key: "new-key" })).toMatchObject({
      base_url: null,
      api_key: null,
    });
  });
});

it("등록된 키가 없는 줄 아는 화면은 키를 지우라고 보내지 않는다", () => {
  const unaware = { ...saved, api_key: fresh.api_key };
  const values = toModelDockValues(unaware);
  expect(values.key_mode).toBe("none");
  for (const base_url of [values.base_url, "https://other.example.com", ""]) {
    expect(toModelDockInput(unaware, { ...values, base_url })).not.toHaveProperty("api_key");
  }
  expect(
    toModelDockInput(unaware, { ...values, key_mode: "new", api_key: "key" }),
  ).toHaveProperty("api_key", "key");
});

describe("다시 받은 ModelDock 설정", () => {
  const from = toModelDockValues(saved);
  const elsewhere = { ...saved, base_url: "https://other.example.com", model: "other" };

  it("고친 입력만 남긴다", () => {
    expect(rebaseModelDock(from, elsewhere, { ...from, model: "mine" })).toMatchObject({
      base_url: "https://other.example.com",
      key_mode: "saved",
      model: "mine",
    });
  });

  it("새 키를 쳤으면 그때 보던 주소를 남겨 다른 주소로 보내지 않는다", () => {
    const typed = { ...from, key_mode: "new" as const, api_key: "my-key" };
    expect(rebaseModelDock(from, elsewhere, typed)).toMatchObject({
      base_url: saved.base_url,
      key_mode: "new",
      api_key: "my-key",
    });
  });

  it("저장된 키를 쓸 수 없게 되면 선택을 옮긴다", () => {
    expect(rebaseModelDock(from, fresh, from).key_mode).toBe("none");
    const other = { ...from, base_url: "https://mine.example.com" };
    expect(rebaseModelDock(toModelDockValues(fresh), saved, other).key_mode).toBe("new");
  });
});

describe("사용 한도", () => {
  const settings = (storage_user_quota_bytes: number) => ({
    import_daily_limit: 20,
    storage_user_quota_bytes,
  });
  const quota = (amount: string, unit: "MB" | "GB", from = 2 * GB) =>
    toLimitInput(settings(from), {
      import_daily_limit: "20",
      storage_user_quota_bytes: amount,
      unit,
    }).storage_user_quota_bytes;

  it("GB로 나누어떨어지면 GB, 아니면 MB로 보여 준다", () => {
    expect(toLimitValues(settings(2 * GB))).toMatchObject({
      storage_user_quota_bytes: "2",
      unit: "GB",
    });
    expect(toLimitValues(settings(1.5 * GB))).toMatchObject({
      storage_user_quota_bytes: "1536",
      unit: "MB",
    });
  });

  it("손대지 않은 용량은 받은 바이트 값을 그대로 보낸다", () => {
    const odd = settings(200_000_001);
    expect(toLimitInput(odd, toLimitValues(odd))).toEqual(odd);
    expect(isLimitsEdited(odd, toLimitValues(odd))).toBe(false);
  });

  it("입력한 단위로 센다", () => {
    expect(quota("1,024", "MB")).toBe(GB);
    expect(quota("3", "GB")).toBe(3 * GB);
  });

  it("비운 횟수를 0과 같게 보지 않는다", () => {
    const none = { ...settings(2 * GB), import_daily_limit: 0 };
    expect(isLimitsEdited(none, { ...toLimitValues(none), import_daily_limit: "" })).toBe(true);
  });

  it("범위를 계약의 문구로 알린다", () => {
    const message = (amount: string, unit: "MB" | "GB", count = "20") =>
      limitSchema
        .safeParse({ import_daily_limit: count, storage_user_quota_bytes: amount, unit })
        .error?.issues.map((issue) => issue.message);
    const wrong = ["100MB부터 1TB까지 입력할 수 있습니다."];
    expect(message("99", "MB")).toEqual(wrong);
    expect(message("100", "MB")).toBeUndefined();
    expect(message("1024", "GB")).toBeUndefined();
    expect(message("1025", "GB")).toEqual(wrong);
    expect(message("1.5", "GB")).toEqual(wrong);
    expect(message("", "GB")).toEqual(wrong);
    expect(message("2", "GB", "1,000")).toBeUndefined();
    expect(message("2", "GB", "1001")).toEqual(["0~1,000 사이의 정수를 입력해 주세요."]);
  });
});
