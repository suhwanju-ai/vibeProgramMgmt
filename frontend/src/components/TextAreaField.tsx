import type { ComponentProps } from "react";

import { controlClass, Field, type FieldInfo } from "./Field";

interface TextAreaFieldProps
  extends Omit<ComponentProps<"textarea">, "id" | "className" | "required">, FieldInfo {}

/** 여러 줄 입력 */
export function TextAreaField({
  label,
  help,
  error,
  required,
  counter,
  rows = 6,
  ...textarea
}: TextAreaFieldProps) {
  return (
    <Field label={label} help={help} error={error} required={required} counter={counter}>
      {(control) => (
        <textarea
          {...textarea}
          {...control}
          rows={rows}
          className={`${controlClass} resize-y py-2`}
        />
      )}
    </Field>
  );
}
