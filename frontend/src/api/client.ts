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

function toApiError(response: Response, payload: unknown): ApiError {
  const parsed = errorEnvelope.safeParse(payload);
  if (!parsed.success) return invalidResponseError(response.status);

  const { code, message, fields, details, request_id } = parsed.data.error;
  const retryAfter = response.headers.get("Retry-After");
  return new ApiError({
    status: response.status,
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
  if (!response.ok) throw toApiError(response, payload);
  if (payload === undefined) throw invalidResponseError(response.status);
  return payload as T;
}

export const api = {
  get: <T>(path: `/api/${string}`, signal?: AbortSignal) =>
    request<T>("GET", path, { signal }),
  post: <T = void>(path: `/api/${string}`, body?: unknown) =>
    request<T>("POST", path, { body }),
  put: <T = void>(path: `/api/${string}`, body?: unknown) =>
    request<T>("PUT", path, { body }),
  patch: <T = void>(path: `/api/${string}`, body?: unknown) =>
    request<T>("PATCH", path, { body }),
  delete: <T = void>(path: `/api/${string}`) => request<T>("DELETE", path),
};
