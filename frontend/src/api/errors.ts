/** 서버 응답이 아니라 화면이 붙이는 코드. API 계약에는 없다. */
export const NETWORK_ERROR = "NETWORK_ERROR";
export const INVALID_RESPONSE = "INVALID_RESPONSE";

const NETWORK_MESSAGE =
  "서버에 연결하지 못했습니다. 인터넷 연결을 확인하고 다시 시도해 주세요.";
const UNEXPECTED_MESSAGE = "일시적인 오류입니다. 잠시 뒤 다시 시도해 주세요.";
const ORIGIN_MESSAGE =
  "이 주소에서는 요청할 수 없습니다. 포털의 원래 주소로 접속해 주세요.";

interface ApiErrorInit {
  /** 응답을 받지 못했으면 0 */
  status: number;
  code: string;
  message: string;
  fields?: Record<string, string>;
  details?: unknown;
  requestId?: string;
  retryAfterSeconds?: number;
}

export class ApiError extends Error {
  override readonly name = "ApiError";
  readonly status: number;
  readonly code: string;
  readonly fields: Record<string, string>;
  /** 일부 코드에만 있다. 형식은 코드마다 다르므로 쓰는 곳에서 검사한다. */
  readonly details: unknown;
  readonly requestId: string | undefined;
  readonly retryAfterSeconds: number | undefined;

  constructor(init: ApiErrorInit, options?: ErrorOptions) {
    super(init.message, options);
    this.status = init.status;
    this.code = init.code;
    this.fields = init.fields ?? {};
    this.details = init.details;
    this.requestId = init.requestId;
    this.retryAfterSeconds = init.retryAfterSeconds;
  }
}

export function networkError(cause: unknown): ApiError {
  return new ApiError(
    { status: 0, code: NETWORK_ERROR, message: NETWORK_MESSAGE },
    { cause },
  );
}

export function invalidResponseError(status: number): ApiError {
  return new ApiError({ status, code: INVALID_RESPONSE, message: UNEXPECTED_MESSAGE });
}

/** 변경 요청이 실패로 끝났지만 서버에서는 처리됐을 수 있는지 */
export function isOutcomeUnknown(error: unknown): boolean {
  return (
    error instanceof ApiError &&
    (error.code === NETWORK_ERROR || error.code === INVALID_RESPONSE || error.status >= 500)
  );
}

/** 없거나 볼 수 없다. 서버는 둘을 구분해 주지 않는다. */
export function isNotFound(error: unknown): boolean {
  return error instanceof ApiError && error.code === "NOT_FOUND";
}

/** 오류 번호를 함께 보여 주지 않는 코드. 나머지는 모르는 코드까지 모두 보여 준다. */
const CODES_WITHOUT_REQUEST_ID = new Set([
  "VALIDATION_ERROR",
  "UNAUTHENTICATED",
  "INVALID_CREDENTIALS",
  "ACCOUNT_PENDING",
  "ACCOUNT_SUSPENDED",
  "RATE_LIMITED",
  "ORIGIN_MISMATCH",
  "FORBIDDEN",
  "NOT_FOUND",
  "GITHUB_URL_INVALID",
  "EDIT_CONFLICT",
  "DUPLICATE_GITHUB_URL",
  "FILE_COUNT_EXCEEDED",
  "FILE_TOO_LARGE",
  "FILE_TYPE_NOT_ALLOWED",
  "QUOTA_EXCEEDED",
  "IMPORT_IN_PROGRESS",
  "IMPORT_DAILY_LIMIT",
  "IMPORT_NOT_AWAITING_CONSENT",
  "PRIVATE_SOURCE_CONFIRM_REQUIRED",
  "LAST_ADMIN",
  "MAIL_CONFIGURED",
]);

/** UX 스펙 3.5의 공통 문구. API 오류가 아니면 기술적인 내용을 숨긴다. */
export function describeError(error: unknown): { message: string; requestId?: string } {
  if (!(error instanceof ApiError)) return { message: UNEXPECTED_MESSAGE };
  if (error.code === "ORIGIN_MISMATCH") return { message: ORIGIN_MESSAGE };
  if (error.requestId === undefined || CODES_WITHOUT_REQUEST_ID.has(error.code)) {
    return { message: error.message };
  }
  return { message: error.message, requestId: error.requestId };
}

const seoulTime = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  hour: "numeric",
  minute: "2-digit",
  hour12: true,
});
const seoulDate = new Intl.DateTimeFormat("ko-KR", {
  timeZone: "Asia/Seoul",
  dateStyle: "short",
});

/** `RATE_LIMITED`를 다시 시도할 수 있는 한국 시각(분 단위 올림). 알 수 없으면 `undefined`다. */
export function describeRetryTime(error: unknown, now: Date): string | undefined {
  if (!(error instanceof ApiError) || error.code !== "RATE_LIMITED") return undefined;
  if (error.retryAfterSeconds === undefined) return undefined;

  const minute = 60_000;
  const retryAt = new Date(
    Math.ceil((now.getTime() + error.retryAfterSeconds * 1000) / minute) * minute,
  );
  const tomorrow = seoulDate.format(retryAt) === seoulDate.format(now) ? "" : "내일 ";
  return `${tomorrow}${seoulTime.format(retryAt)} 이후 다시 시도할 수 있습니다.`;
}
