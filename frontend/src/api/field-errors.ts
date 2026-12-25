import type { FieldPath, FieldValues, UseFormSetError } from "react-hook-form";

import { ApiError } from "./errors";

/** `fields`가 입력란을 가리키는 코드 */
const hasFields = (error: unknown): error is ApiError =>
  error instanceof ApiError &&
  (error.code === "VALIDATION_ERROR" || error.code === "GITHUB_URL_INVALID");

/** 입력란에 모두 보여 줄 수 있는 오류인지. 아니면 양식 위 알림에도 보여 준다. */
export function isFieldError(error: unknown, fieldNames: readonly string[]): boolean {
  if (!hasFields(error)) return false;
  const keys = Object.keys(error.fields);
  return keys.length > 0 && keys.every((key) => fieldNames.includes(key));
}

/** 서버의 `fields`를 입력란에 보여 준다. `fieldNames`는 화면에 보이는 순서다. */
export function showFieldErrors<T extends FieldValues>(
  error: unknown,
  fieldNames: readonly FieldPath<T>[],
  setError: UseFormSetError<T>,
): void {
  if (!hasFields(error)) return;
  const shouldFocus = isFieldError(error, fieldNames);
  fieldNames
    .filter((name) => error.fields[name])
    .forEach((name, index) =>
      setError(
        name,
        { type: "server", message: error.fields[name] },
        { shouldFocus: shouldFocus && index === 0 },
      ),
    );
}
