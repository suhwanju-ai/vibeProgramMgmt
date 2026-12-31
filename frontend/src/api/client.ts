import { z } from "zod";

import { ApiError, invalidResponseError, networkError } from "./errors";

// CSP가 eval을 막으므로 zod의 JIT 시도를 끈다.
z.config({ jitless: true });

const errorEnvelope = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    fields: z.record(z.string(), z.string()),
    details: z.unknown().optional(),
    request_id: z.string(),
  }),
});

type Method = "GET" | "POST" | "PUT" | "PATCH" | "DELETE";

interface RequestOptions {
  body?: unknown;
  signal?: AbortSignal;
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

function toApiError(status: number, retryAfter: string | null, payload: unknown): ApiError {
  const parsed = errorEnvelope.safeParse(payload);
  if (!parsed.success) return invalidResponseError(status);

  const { code, message, fields, details, request_id } = parsed.data.error;
  return new ApiError({
    status,
    code,
    message,
    fields,
    details,
    requestId: request_id,
    retryAfterSeconds:
      retryAfter !== null && /^\d+$/.test(retryAfter) ? Number(retryAfter) : undefined,
  });
}

/**
 * `/api`를 부르고 JSON 본문을 돌려준다. `204`는 `undefined`다.
 * 실패하면 항상 `ApiError`를 던진다. 단, `signal`로 취소하면 취소 이유를 그대로 던진다.
 */
async function request<T>(
  method: Method,
  path: `/api/${string}`,
  { body, signal }: RequestOptions = {},
): Promise<T> {
  let response: Response;
  let text: string;
  try {
    response = await fetch(path, {
      method,
      headers: {
        Accept: "application/json",
        ...(body === undefined ? {} : { "Content-Type": "application/json" }),
      },
      body: body === undefined ? undefined : JSON.stringify(body),
      signal,
    });
    text = await response.text();
  } catch (error) {
    if (signal?.aborted) throw error;
    throw networkError(error);
  }

  if (response.status === 204) return undefined as T;

  const payload = parseJson(text);
  if (!response.ok) {
    throw toApiError(response.status, response.headers.get("Retry-After"), payload);
  }
  if (payload === undefined) throw invalidResponseError(response.status);
  return payload as T;
}

interface UploadOptions {
  /** 취소하면 `signal.reason`을 던진다. 서버에는 이미 저장됐을 수 있다. */
  signal: AbortSignal;
  onProgress: (sentBytes: number) => void;
  /** 다 보내고 서버의 답을 기다리기 시작할 때 */
  onSent: () => void;
}

/**
 * 파일 내용을 본문으로 그대로 보낸다. 결과는 `request`와 같다.
 * `fetch`는 보낸 양을 알려 주지 않아 `XMLHttpRequest`를 쓴다.
 */
export function uploadFile<T>(
  path: `/api/${string}`,
  body: Blob,
  { signal, onProgress, onSent }: UploadOptions,
): Promise<T> {
  return new Promise((resolve, reject) => {
    signal.throwIfAborted();
    const xhr = new XMLHttpRequest();
    const abort = () => xhr.abort();
    signal.addEventListener("abort", abort);
    xhr.open("POST", path);
    xhr.setRequestHeader("Accept", "application/json");
    xhr.setRequestHeader("Content-Type", "application/octet-stream");
    xhr.upload.onprogress = (event) => onProgress(event.loaded);
    xhr.upload.onload = onSent;
    xhr.onload = () => {
      const payload = parseJson(xhr.responseText);
      if (xhr.status < 200 || xhr.status >= 300) {
        reject(toApiError(xhr.status, xhr.getResponseHeader("Retry-After"), payload));
      } else if (payload === undefined) {
        reject(invalidResponseError(xhr.status));
      } else {
        resolve(payload as T);
      }
    };
    xhr.onerror = () => reject(networkError(undefined));
    xhr.onabort = () => reject(signal.reason);
    xhr.onloadend = () => signal.removeEventListener("abort", abort);
    xhr.send(body);
  });
}

export const api = {
  get: <T>(path: `/api/${string}`, signal?: AbortSignal) =>
    request<T>("GET", path, { signal }),
  post: <T = void>(path: `/api/${string}`, body?: unknown, signal?: AbortSignal) =>
    request<T>("POST", path, { body, signal }),
  put: <T = void>(path: `/api/${string}`, body?: unknown) =>
    request<T>("PUT", path, { body }),
  patch: <T = void>(path: `/api/${string}`, body?: unknown) =>
    request<T>("PATCH", path, { body }),
  delete: <T = void>(path: `/api/${string}`) => request<T>("DELETE", path),
};
