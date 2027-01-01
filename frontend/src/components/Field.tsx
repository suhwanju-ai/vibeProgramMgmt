import { type ReactNode, useId } from "react";

export interface FieldInfo {
  label: string;
  help?: ReactNode;
  error?: string;
  /** 이름을 눈에 보이지 않게 한다. `md`는 768px 이상에서만이다. 고른 값이 스스로 뜻을 전하는 조건에만 쓴다. */
  hideLabel?: "always" | "md";
  /** 이름 뒤에 `필수`를 쓴다. */
  required?: boolean;
  /** 입력란 아래 오른쪽의 글자 수 */
  counter?: ReactNode;
  /** 이름 오른쪽의 버튼 */
  action?: ReactNode;
  /** 자동 정리가 채운 뒤 고치지 않은 값이면 이름 옆에 `자동 작성`을 붙인다. */
  autoFilled?: boolean;
}

/** 입력 요소에 그대로 넘기는 속성 */
interface ControlProps {
  id: string;
  "aria-invalid": true | undefined;
  "aria-required": true | undefined;
  "aria-describedby": string | undefined;
}

interface FieldProps extends FieldInfo {
  children: (control: ControlProps) => ReactNode;
}

export const controlClass =
  "min-h-11 w-full min-w-0 flex-1 rounded-control border border-line-strong bg-surface px-3 text-input placeholder:text-muted aria-invalid:border-danger";

const hiddenLabelClasses = { always: "sr-only", md: "md:sr-only" };

export function RequiredMark() {
  return <span className="ml-1 text-caption font-normal text-muted">필수</span>;
}

/** 입력란의 이름이 바뀌지 않게 `<label>` 밖에 두고 `id`를 `aria-describedby`로 연결한다. */
export function AutoFilledBadge({ id }: { id: string }) {
  return (
    <span id={id} className="rounded-control bg-info-bg px-2 text-caption text-info">
      자동 작성
    </span>
  );
}

/** 이름, 입력 요소, 오류, 도움말을 묶고 서로 연결한다. */
export function Field({
  label,
  hideLabel,
  help,
  error,
  required,
  counter,
  action,
  autoFilled,
  children,
}: FieldProps) {
  const id = useId();
  const badgeId = `${id}-badge`;
  const helpId = `${id}-help`;
  const errorId = `${id}-error`;
  const labelText = (
    <label
      htmlFor={id}
      className={`text-label ${hideLabel ? hiddenLabelClasses[hideLabel] : ""}`}
    >
      {label}
      {required && (
        <>
          {" "}
          <RequiredMark />
        </>
      )}
    </label>
  );
  const labelElement = autoFilled ? (
    <div className="flex flex-wrap items-center gap-x-2">
      {labelText}
      <AutoFilledBadge id={badgeId} />
    </div>
  ) : (
    labelText
  );

  return (
    // `data-invalid`는 첫 오류로 초점을 옮길 때 쓴다(focusFirstError).
    <div className="flex flex-col gap-1" data-invalid={error ? "" : undefined}>
      {action ? (
        <div className="flex items-center justify-between gap-4">
          {labelElement}
          <div className="shrink-0">{action}</div>
        </div>
      ) : (
        labelElement
      )}
      {children({
        id,
        "aria-invalid": error ? true : undefined,
        "aria-required": required || undefined,
        "aria-describedby":
          [autoFilled && badgeId, help && helpId, error && errorId].filter(Boolean).join(" ") ||
          undefined,
      })}
      {error && (
        <p id={errorId} className="text-caption text-danger">
          오류: {error}
        </p>
      )}
      {(help || counter) && (
        <div className="flex flex-wrap justify-between gap-x-4 text-caption text-muted">
          {help && <p id={helpId}>{help}</p>}
          {counter && <p className="ml-auto">{counter}</p>}
        </div>
      )}
    </div>
  );
}

/** 화면 순서로 첫 오류 입력란에 초점을 둔다. 묶음 오류는 묶음의 첫 입력 요소로 간다. */
export function focusFirstError(form: HTMLFormElement | null) {
  form
    ?.querySelector("[data-invalid]")
    ?.querySelector<HTMLElement>("input:enabled, select:enabled, textarea:enabled")
    ?.focus();
}
