import type { ComponentProps } from "react";

import { controlClass, Field } from "./Field";
import { Icon } from "./Icon";

interface SearchFieldProps
  extends Omit<ComponentProps<"input">, "id" | "className" | "type" | "placeholder"> {
  label: string;
  error?: string;
}

/** 돋보기가 있는 검색란. 이름은 자리 글로 보이고, 입력한 뒤에도 낭독기에는 남는다. */
export function SearchField({ label, error, ...input }: SearchFieldProps) {
  return (
    <Field label={label} hideLabel="always" error={error}>
      {(control) => (
        <div className="relative flex">
          <span className="pointer-events-none absolute inset-y-0 left-3 grid place-items-center text-muted">
            <Icon name="search" className="size-4.5" />
          </span>
          <input
            type="search"
            placeholder={label}
            enterKeyHint="search"
            autoComplete="off"
            {...input}
            {...control}
            className={`${controlClass} pl-9.5`}
          />
        </div>
      )}
    </Field>
  );
}
