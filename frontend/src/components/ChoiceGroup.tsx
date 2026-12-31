import { type ComponentProps, type ReactNode, useId } from "react";

import { AutoFilledBadge, RequiredMark } from "./Field";

interface GroupProps {
  legend: string;
  /** 묶음 아래에 항상 보이는 설명 */
  help?: string;
  error?: string;
  required?: boolean;
  /** 라디오 묶음이면 켠다. */
  radio?: boolean;
  /** 자동 정리가 채운 뒤 고치지 않은 값이면 이름 옆에 `자동 작성`을 붙인다. */
  autoFilled?: boolean;
  /** 자리가 있으면(544px 이상) 세 칸으로 나란히 놓는다. */
  row?: boolean;
  /** 묶음에 관해 미리 알릴 것. 설명으로도 읽힌다. */
  note?: string;
  children: ReactNode;
}

/** 이름이 있는 입력 묶음. 묶음 전체의 오류는 이름 바로 아래에 둔다. */
export function FieldGroup({
  legend,
  help,
  error,
  required,
  radio,
  autoFilled,
  note,
  row,
  children,
}: GroupProps) {
  const id = useId();
  const badgeId = `${id}-badge`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const noteId = `${id}-note`;
  return (
    <fieldset
      role={radio ? "radiogroup" : undefined}
      aria-required={(radio && required) || undefined}
      aria-invalid={(radio && error !== undefined) || undefined}
      aria-describedby={
        [autoFilled && badgeId, help && helpId, note && noteId, error && errorId]
          .filter(Boolean)
          .join(" ") || undefined
      }
      data-invalid={error ? "" : undefined}
      className="min-w-0"
    >
      <legend className="text-label">
        {legend}
        {required && (
          <>
            {" "}
            <RequiredMark />
          </>
        )}
        {autoFilled && (
          // 묶음의 이름에 들어가지 않게 하고 설명으로만 읽는다.
          <span aria-hidden="true" className="ml-2">
            <AutoFilledBadge id={badgeId} />
          </span>
        )}
      </legend>
      {error && (
        <p id={errorId} className="mt-1 text-caption text-danger">
          오류: {error}
        </p>
      )}
      <div className="@container mt-2">
        <div className={`grid gap-2 ${row ? "@min-[34rem]:grid-cols-3" : ""}`}>{children}</div>
      </div>
      {help && (
        <p id={helpId} className="mt-2 text-caption text-muted">
          {help}
        </p>
      )}
      {note && (
        <p id={noteId} className="mt-2 text-caption text-warning">
          {note}
        </p>
      )}
    </fieldset>
  );
}

interface ChoiceProps extends Omit<ComponentProps<"input">, "id" | "className"> {
  type: "radio" | "checkbox";
  label: string;
  help?: string;
}

/** 한 줄 전체를 누를 수 있는 라디오나 체크 상자 */
export function Choice({ label, help, ...input }: ChoiceProps) {
  const helpId = useId();
  return (
    <label className="flex min-h-11 min-w-0 cursor-pointer items-center gap-3 rounded-control border border-line-strong px-3 py-2 transition-colors hover:bg-paper has-checked:border-primary has-checked:bg-success-bg has-disabled:cursor-default has-disabled:opacity-70">
      <input
        {...input}
        aria-describedby={help ? helpId : undefined}
        aria-label={label}
        className="size-5 shrink-0 accent-primary"
      />
      <span className="min-w-0">
        {label}
        {help && (
          <span id={helpId} className="block text-caption text-muted">
            {help}
          </span>
        )}
      </span>
    </label>
  );
}
