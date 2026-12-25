import type { FieldPath, FieldValues, UseFormSetError } from "react-hook-form";

import { ApiError } from "./errors";

/** 입력란에 모두 보여 줄 수 있는 오류인지. 아니면 양식 위 알림에도 보여 준다. */
export function isFieldError(error: unknown, fieldNames: readonly string[]): boolean {
  if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return false;
  const keys = Object.keys(error.fields);
  return keys.length > 0 && keys.every((key) => fieldNames.includes(key));
}

/** 서버의 `fields`를 입력란에 보여 준다. `fieldNames`는 화면에 보이는 순서다. */
export function showFieldErrors<T extends FieldValues>(
  error: unknown,
  fieldNames: readonly FieldPath<T>[],
  setError: UseFormSetError<T>,
): void {
  if (!(error instanceof ApiError) || error.code !== "VALIDATION_ERROR") return;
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
