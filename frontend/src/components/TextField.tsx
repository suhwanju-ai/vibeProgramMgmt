import { type ComponentProps, type ReactNode, useId } from "react";

export interface TextFieldProps extends Omit<ComponentProps<"input">, "id" | "className"> {
  label: string;
  help?: string;
  error?: string;
  /** 입력란 오른쪽에 붙는 버튼 */
  trailing?: ReactNode;
}

export function TextField({ label, help, error, trailing, ...input }: TextFieldProps) {
  const id = useId();
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const describedBy = [help && helpId, error && errorId].filter(Boolean).join(" ");

  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-label">
        {label}
      </label>
      <div className="flex gap-2">
        <input
          {...input}
          id={id}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy || undefined}
          className="min-h-11 w-full min-w-0 flex-1 rounded-control border border-line-strong bg-surface px-3 text-input aria-invalid:border-danger"
        />
        {trailing}
      </div>
      {error && (
        <p id={errorId} className="text-caption text-danger">
          오류: {error}
        </p>
      )}
      {help && (
        <p id={helpId} className="text-caption text-muted">
          {help}
        </p>
      )}
    </div>
  );
}
