import type { ComponentProps, ReactNode } from "react";

import { controlClass, Field, type FieldInfo } from "./Field";

export interface TextAreaFieldProps
  extends Omit<ComponentProps<"textarea">, "id" | "className" | "required" | "hidden">, FieldInfo {
  /** 있으면 입력란 자리에 대신 보여 준다. 입력란은 숨기기만 해서 값과 되돌리기 기록이 남는다. */
  preview?: ReactNode;
  /** 있으면 `rows`에서 시작해 글을 따라 이만큼까지 커지고, 넘으면 안에서 스크롤한다. */
  maxRows?: number;
}

/** 줄 수에 맞는 높이. 줄은 `text-input`, 나머지는 위아래 여백과 테두리다. */
const heightOf = (rows: number) => `calc(${rows * 1.5 + 1}rem + 2px)`;

/** 여러 줄 입력 */
export function TextAreaField({
  label,
  help,
  error,
  required,
  counter,
  action,
  autoFilled,
  preview,
  rows = 6,
  maxRows,
  ...textarea
}: TextAreaFieldProps) {
  return (
    <Field
      label={label}
      help={help}
      error={error}
      required={required}
      counter={counter}
      action={action}
      autoFilled={autoFilled}
    >
      {(control) => (
        <>
          <textarea
            {...textarea}
            {...control}
            rows={rows}
            hidden={Boolean(preview)}
            className={`${controlClass} resize-y py-2 ${
              maxRows ? "field-sizing-content overscroll-contain" : ""
            }`}
            style={maxRows ? { minHeight: heightOf(rows), maxHeight: heightOf(maxRows) } : undefined}
          />
          {preview}
        </>
      )}
    </Field>
  );
}
