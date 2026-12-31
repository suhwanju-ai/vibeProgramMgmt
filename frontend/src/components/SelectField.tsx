import type { ComponentProps } from "react";

import { controlClass, Field, type FieldInfo } from "./Field";

interface SelectFieldProps
  extends Omit<ComponentProps<"select">, "id" | "className" | "required">, FieldInfo {}

/** 선택 상자. `children`은 `<option>`이다. */
export function SelectField({
  label,
  hideLabel,
  help,
  error,
  required,
  counter,
  autoFilled,
  ...select
}: SelectFieldProps) {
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
      {(control) => <select {...select} {...control} className={controlClass} />}
    </Field>
  );
}
