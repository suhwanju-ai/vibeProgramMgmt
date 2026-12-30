import type { ComponentProps, ReactNode } from "react";

import { controlClass, Field, type FieldInfo } from "./Field";

export interface TextFieldProps
  extends Omit<ComponentProps<"input">, "id" | "className" | "required">, FieldInfo {
  /** 입력란 오른쪽에 붙는 버튼 */
  trailing?: ReactNode;
}

export function TextField({
  label,
  hideLabel,
  help,
  error,
  required,
  counter,
  autoFilled,
  trailing,
  ...input
}: TextFieldProps) {
  return (
    <Field
      label={label}
      hideLabel={hideLabel}
      help={help}
      error={error}
      required={required}
      counter={counter}
      autoFilled={autoFilled}
    >
      {(control) => (
        <div className="flex gap-2">
          <input {...input} {...control} className={controlClass} />
          {trailing}
        </div>
      )}
    </Field>
  );
}
