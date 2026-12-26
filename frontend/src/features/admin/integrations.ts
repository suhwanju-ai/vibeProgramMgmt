import { type QueryClient, queryOptions, useMutation, useQueryClient } from "@tanstack/react-query";
import { z } from "zod";

import { api } from "../../api/client";
import { isOutcomeUnknown } from "../../api/errors";
import { maxCharacters } from "../auth/fields";
import { assertSameMember } from "../auth/session";

/** 저장된 키. 12자보다 짧은 키는 끝 4자리를 주지 않는다. */
export type SavedKey =
  | { registered: true; last4: string | null; updated_at: string }
  | { registered: false; last4: null; updated_at: null };

export interface ModelDockSettings {
  base_url: string | null;
  model: string | null;
  timeout_seconds: number;
  max_input_chars: number;
  api_key: SavedKey;
}

export interface LimitSettings {
  import_daily_limit: number;
  storage_user_quota_bytes: number;
}

/** `GET /api/admin/integrations` (3단계 API 계약 3.1) */
export interface Integrations {
  modeldock: ModelDockSettings;
  limits: LimitSettings;
}

/** `api_key`는 생략하면 저장된 키를 그대로 쓰고 `null`이면 지운다. */
interface ModelDockInput extends Omit<ModelDockSettings, "api_key"> {
  api_key?: string | null;
}

interface IntegrationsInput {
  modeldock: ModelDockInput;
  limits: LimitSettings;
}

/** 연결에 실패해도 `200`이고 이유는 `message`에 있다(계약 3.5). */
export interface ConnectionResult {
  ok: boolean;
  duration_ms: number;
  error_code: string | null;
  message: string;
}

export const integrationsQuery = queryOptions({
  queryKey: ["admin", "integrations"],
  queryFn: ({ signal }) => api.get<Integrations>("/api/admin/integrations", signal),
});

export const refreshIntegrations = (queryClient: QueryClient) =>
  void queryClient.invalidateQueries({ queryKey: integrationsQuery.queryKey });

/**
 * 설정 한 묶음을 저장한다. 다른 묶음은 보내지도, 응답으로 바꾸지도 않는다.
 * 키가 요청 캐시에 남지 않도록 `mutate`의 인자로 받지 않고 보낼 때 `readInput`으로 읽는다.
 */
export function useSaveIntegrations<Group extends keyof Integrations>(
  memberId: string,
  group: Group,
  readInput: () => IntegrationsInput[Group],
) {
  const queryClient = useQueryClient();
  return useMutation({
    mutationFn: async (): Promise<Integrations[Group]> => {
      const body = { [group]: readInput() };
      await assertSameMember(queryClient, memberId);
      return (await api.put<Integrations>("/api/admin/integrations", body))[group];
    },
    onSuccess: async (saved) => {
      // 저장하기 전에 시작한 조회가 나중에 끝나 옛 상태로 되돌리지 않게 한다.
      await queryClient.cancelQueries({ queryKey: integrationsQuery.queryKey });
      queryClient.setQueryData(
        integrationsQuery.queryKey,
        (current) => current && { ...current, [group]: saved },
      );
    },
    // 응답만 잃고 저장은 됐을 수 있다.
    onError: (error) => {
      if (isOutcomeUnknown(error)) refreshIntegrations(queryClient);
    },
  });
}

/** 쉼표가 든 숫자도 받는다. */
const digits = (text: string) => text.trim().replaceAll(",", "");

const integerText = (min: number, max: number) =>
  z.string().refine((text) => {
    const value = digits(text);
    return /^\d+$/.test(value) && Number(value) >= min && Number(value) <= max;
  }, `${min.toLocaleString("ko-KR")}~${max.toLocaleString("ko-KR")} 사이의 정수를 입력해 주세요.`);

// ModelDock 연결

/** 저장된 키 사용, 새 키 입력, 키 없이 연결 */
export type KeyMode = "saved" | "new" | "none";

export interface ModelDockValues {
  base_url: string;
  key_mode: KeyMode;
  api_key: string;
  model: string;
  timeout_seconds: string;
  max_input_chars: string;
}

/** 서버의 `fields`가 가리키는 항목. 화면에 보이는 순서다. */
export const modelDockFields = [
  "base_url",
  "api_key",
  "model",
  "timeout_seconds",
  "max_input_chars",
] as const;
/** 연결 시험에 쓰이는 항목 */
export const testFields = ["base_url", "api_key", "model"] as const;

export const isConfigured = ({ base_url, model }: ModelDockSettings) =>
  Boolean(base_url && model);

export function toModelDockValues(settings: ModelDockSettings): ModelDockValues {
  return {
    base_url: settings.base_url ?? "",
    key_mode: settings.api_key.registered ? "saved" : "none",
    api_key: "",
    model: settings.model ?? "",
    timeout_seconds: String(settings.timeout_seconds),
    max_input_chars: String(settings.max_input_chars),
  };
}

/**
 * 같은 주소인지 비교할 때만 쓴다. 저장할 주소는 서버가 정리하고, 키를 다시 받을지도 서버가 마지막에 판단한다.
 * `URL`은 `0x7f.1` 같은 호스트까지 바꾸므로 쓰지 않는다.
 */
export function comparableAddress(text: string): string {
  const [, scheme, host, path] = /^(https?):\/\/([^/?#]*)(.*)$/i.exec(text.trim()) ?? [];
  if (scheme === undefined || host === undefined || path === undefined) return text.trim();
  const protocol = scheme.toLowerCase();
  const defaultPort = protocol === "https" ? /:443$/ : /:80$/;
  return `${protocol}://${host.toLowerCase().replace(defaultPort, "")}${path
    .replace(/\/+$/, "")
    .replace(/\/v1$/, "")
    .replace(/\/+$/, "")}`;
}

export const isSavedAddress = (settings: ModelDockSettings, address: string) =>
  comparableAddress(address) === comparableAddress(settings.base_url ?? "");

/** 키는 저장된 주소에만 보낸다(계약 3.3). */
export const canUseSavedKey = (settings: ModelDockSettings, address: string) =>
  settings.api_key.registered && isSavedAddress(settings, address);

/** 저장된 연결을 끊는 입력. 처음부터 주소가 없던 화면은 아니다. */
export const isDisconnecting = (settings: ModelDockSettings, address: string) =>
  settings.base_url !== null && address.trim() === "";

const ADDRESS_REQUIRED = "ModelDock 주소를 입력해 주세요.";

type IssueReporter = (path: keyof ModelDockValues, message: string) => void;

function checkNewKey({ key_mode, api_key }: ModelDockValues, report: IssueReporter) {
  if (key_mode !== "new") return;
  const key = api_key.trim();
  if (key === "") report("api_key", "API 키를 입력해 주세요.");
  else if (!/^[\x21-\x7E]{1,512}$/.test(key)) {
    report("api_key", "API 키 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요.");
  }
}

/** 주소의 형식과 http를 쓸 수 있는 주소는 서버가 검사한다. */
export const modelDockSchema = (settings: ModelDockSettings) =>
  z
    .object({
      base_url: z.string(),
      key_mode: z.enum(["saved", "new", "none"]),
      api_key: z.string(),
      model: z.string().trim().check(maxCharacters(200)),
      timeout_seconds: integerText(10, 600),
      max_input_chars: integerText(2_000, 200_000),
    })
    .superRefine(
      (values, context) => {
        if (isDisconnecting(settings, values.base_url)) return;
        const report: IssueReporter = (path, message) =>
          context.addIssue({ code: "custom", path: [path], message });
        checkNewKey(values, report);
        // 주소 없이 키만 저장할 수는 없다.
        if (values.key_mode === "new" && values.base_url.trim() === "") {
          report("base_url", ADDRESS_REQUIRED);
        }
      },
      // 숫자가 틀렸어도 키의 오류를 함께 보여 준다.
      { when: () => true },
    );

/** 연결 시험에 필요한 항목만 검사한다. 제한 시간과 입력 길이 상한은 시험에 쓰이지 않는다. */
export function findTestErrors(values: ModelDockValues): Partial<Record<string, string>> {
  const errors: Partial<Record<string, string>> = {};
  const report: IssueReporter = (path, message) => {
    errors[path] = message;
  };
  if (values.base_url.trim() === "") report("base_url", ADDRESS_REQUIRED);
  checkNewKey(values, report);
  if (values.model.trim() === "") report("model", "모델 이름을 입력해 주세요.");
  return errors;
}

/** 저장하면 등록된 키가 지워지는지 */
export const erasesKey = (settings: ModelDockSettings, values: ModelDockValues) =>
  settings.api_key.registered &&
  (values.base_url.trim() === "" || values.key_mode === "none");

/**
 * 등록된 키를 지우기로 한 때만 `null`을 보낸다. 등록된 키가 없는 줄 아는 화면은 `api_key`를 생략한다.
 * 그사이 다른 관리자가 등록한 키를 모르고 지우지 않는다(계약 3.3).
 */
function savedKeyInput(settings: ModelDockSettings, values: ModelDockValues) {
  if (erasesKey(settings, values)) return { api_key: null };
  if (values.base_url.trim() !== "" && values.key_mode === "new") {
    return { api_key: values.api_key.trim() };
  }
  return {};
}

export function toModelDockInput(
  settings: ModelDockSettings,
  values: ModelDockValues,
): ModelDockInput {
  const base_url = values.base_url.trim() || null;
  return {
    base_url,
    model: values.model.trim() || null,
    timeout_seconds: Number(digits(values.timeout_seconds)),
    max_input_chars: Number(digits(values.max_input_chars)),
    ...savedKeyInput(settings, values),
  };
}

/** 시험은 아무것도 지우지 않으므로 `키 없이 연결`이면 항상 `null`을 보내 키 없이 시험한다. */
export function testConnection(values: ModelDockValues): Promise<ConnectionResult> {
  const { key_mode, api_key } = values;
  return api.post("/api/admin/integrations/modeldock/test", {
    base_url: values.base_url.trim(),
    model: values.model.trim(),
    ...(key_mode === "saved" ? {} : { api_key: key_mode === "new" ? api_key.trim() : null }),
  });
}

/** 연결 시험에 쓰인 값이 저장된 값과 다른지 */
export function isConnectionEdited(settings: ModelDockSettings, values: ModelDockValues): boolean {
  return (
    !isSavedAddress(settings, values.base_url) ||
    values.key_mode !== toModelDockValues(settings).key_mode ||
    values.model.trim() !== (settings.model ?? "")
  );
}

export function isModelDockEdited(settings: ModelDockSettings, values: ModelDockValues): boolean {
  return (
    isConnectionEdited(settings, values) ||
    digits(values.timeout_seconds) !== String(settings.timeout_seconds) ||
    digits(values.max_input_chars) !== String(settings.max_input_chars)
  );
}

/** 새로 받은 설정으로 바꾸되 `from`에서 고친 입력은 남긴다. */
export function rebaseModelDock(
  from: ModelDockValues,
  settings: ModelDockSettings,
  current: ModelDockValues,
): ModelDockValues {
  const next = toModelDockValues(settings);
  const merged = { ...current };
  for (const name of ["model", "timeout_seconds", "max_input_chars"] as const) {
    if (current[name] === from[name]) merged[name] = next[name];
  }
  // 새 키를 쳤으면 그때 보던 주소도 남긴다. 다른 관리자가 바꾼 주소로 그 키가 가지 않게 한다.
  if (current.api_key === from.api_key) {
    if (current.base_url === from.base_url) merged.base_url = next.base_url;
    if (current.key_mode === from.key_mode) {
      merged.key_mode = next.key_mode;
      merged.api_key = "";
    }
  }
  if (merged.key_mode === "saved" && !canUseSavedKey(settings, merged.base_url)) {
    merged.key_mode = settings.api_key.registered ? "new" : "none";
  }
  return merged;
}

// 사용 한도

const unitBytes = { MB: 1024 ** 2, GB: 1024 ** 3 };
export type QuotaUnit = keyof typeof unitBytes;
export const quotaUnits: QuotaUnit[] = ["MB", "GB"];

export interface LimitValues {
  import_daily_limit: string;
  /** `unit`으로 센 숫자. 서버의 오류를 연결하려고 항목 이름을 같게 둔다. */
  storage_user_quota_bytes: string;
  unit: QuotaUnit;
}

export const limitFields = ["import_daily_limit", "storage_user_quota_bytes"] as const;

export function toLimitValues(settings: LimitSettings): LimitValues {
  const bytes = settings.storage_user_quota_bytes;
  const unit = bytes % unitBytes.GB === 0 ? "GB" : "MB";
  return {
    import_daily_limit: String(settings.import_daily_limit),
    storage_user_quota_bytes: String(Math.round(bytes / unitBytes[unit])),
    unit,
  };
}

export const limitSchema = z
  .object({
    import_daily_limit: integerText(0, 1_000),
    storage_user_quota_bytes: z.string(),
    unit: z.enum(["MB", "GB"]),
  })
  .superRefine(
    ({ storage_user_quota_bytes, unit }, context) => {
      const amount = digits(storage_user_quota_bytes);
      const bytes = /^\d+$/.test(amount) ? Number(amount) * unitBytes[unit] : 0;
      if (bytes >= 100 * unitBytes.MB && bytes <= 1024 * unitBytes.GB) return;
      context.addIssue({
        code: "custom",
        path: ["storage_user_quota_bytes"],
        message: "100MB부터 1TB까지 입력할 수 있습니다.",
      });
    },
    { when: () => true },
  );

/** 용량에 손대지 않았으면 받은 바이트 값을 그대로 보낸다. MB로 나누어떨어지지 않을 수 있다. */
export function toLimitInput(settings: LimitSettings, values: LimitValues): LimitSettings {
  const saved = toLimitValues(settings);
  const amount = digits(values.storage_user_quota_bytes);
  const untouched = amount === saved.storage_user_quota_bytes && values.unit === saved.unit;
  return {
    import_daily_limit: Number(digits(values.import_daily_limit)),
    storage_user_quota_bytes: untouched
      ? settings.storage_user_quota_bytes
      : Number(amount) * unitBytes[values.unit],
  };
}

/** 틀린 숫자는 `NaN`이 되어 고친 것으로 본다. 비운 칸은 `0`이 되므로 따로 본다. */
export function isLimitsEdited(settings: LimitSettings, values: LimitValues): boolean {
  const input = toLimitInput(settings, values);
  return limitFields.some(
    (name) => digits(values[name]) === "" || input[name] !== settings[name],
  );
}

export function rebaseLimits(
  from: LimitValues,
  settings: LimitSettings,
  current: LimitValues,
): LimitValues {
  const next = toLimitValues(settings);
  const quotaKept =
    current.storage_user_quota_bytes !== from.storage_user_quota_bytes ||
    current.unit !== from.unit;
  return {
    import_daily_limit:
      current.import_daily_limit === from.import_daily_limit
        ? next.import_daily_limit
        : current.import_daily_limit,
    storage_user_quota_bytes: quotaKept
      ? current.storage_user_quota_bytes
      : next.storage_user_quota_bytes,
    unit: quotaKept ? current.unit : next.unit,
  };
}
