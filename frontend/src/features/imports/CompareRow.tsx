import { type ReactNode, type Ref, useId, useLayoutEffect, useRef, useState } from "react";

import { buttonClass } from "../../components/button-class";
import { typeNames } from "../programs/program";
import { fieldLabels } from "../programs/program-form";
import type { CompareKey, ComparedValues } from "./compare";

/** 원문 글자 그대로 보여 준다. Markdown과 주소도 바꾸지 않아 저장될 내용의 차이가 보인다. */
function Value({ values, name }: { values: ComparedValues; name: CompareKey }) {
  const value = values[name];
  if (value === null || value.length === 0) return <p className="text-muted">비어 있음</p>;
  if (name === "features") {
    return (
      <ul className="flex list-disc flex-col gap-1 pl-5">
        {values.features.map((feature, index) => (
          <li key={index}>
            <bdi>{feature}</bdi>
          </li>
        ))}
      </ul>
    );
  }
  if (values.type !== "" && name === "type") return <p>{typeNames[values.type]}</p>;
  return (
    <p className="whitespace-pre-wrap">
      <bdi>{Array.isArray(value) ? value.join(", ") : value}</bdi>
    </p>
  );
}

/** 접었을 때의 높이. 본문 열 줄이다. */
const COLLAPSED = "max-h-60";

interface CompareRowProps {
  name: CompareKey;
  saved: ComparedValues;
  drafted: ComparedValues;
  checked: boolean;
  disabled: boolean;
  /** 비교를 새로 만들면서 기존 값이 바뀌었는지 */
  justChanged: boolean;
  error?: string;
  onChange: () => void;
  checkboxRef: Ref<HTMLInputElement>;
  /** 체크 상자 아래의 안내. 설명으로도 읽힌다. */
  note?: ReactNode;
  /** 안내 아래의 링크 */
  action?: ReactNode;
  /** 이 항목을 고른 뒤에 정할 것 */
  children?: ReactNode;
}

/** 달라진 항목 하나 (UX 스펙 7.2) */
export function CompareRow({
  name,
  saved,
  drafted,
  checked,
  disabled,
  justChanged,
  error,
  onChange,
  checkboxRef,
  note,
  action,
  children,
}: CompareRowProps) {
  const id = useId();
  const label = fieldLabels[name];
  const contentRef = useRef<HTMLDivElement>(null);
  const [isLong, setIsLong] = useState(false);
  const [expanded, setExpanded] = useState(false);

  // 줄 수는 너비와 글꼴에 따라 달라지므로 그린 뒤에 잰다.
  useLayoutEffect(() => {
    const content = contentRef.current!;
    const measure = () => {
      const values = [...content.querySelectorAll<HTMLElement>("[data-value]")];
      const limit = 15 * parseFloat(getComputedStyle(document.documentElement).fontSize);
      setIsLong(values.some((value) => value.offsetHeight > limit + 1));
    };
    measure();
    const observer = new ResizeObserver(measure);
    content.querySelectorAll("[data-value]").forEach((value) => observer.observe(value));
    return () => observer.disconnect();
  }, []);

  const columns = [
    ["기존", saved, `${id}-saved`],
    ["새 초안", drafted, `${id}-drafted`],
  ] as const;

  return (
    <section
      aria-label={label}
      className="flex flex-col gap-3 rounded-panel border border-line bg-surface p-4 has-checked:border-primary"
    >
      <div>
        <h3>
          <label className="flex min-h-11 cursor-pointer items-center gap-3 text-label has-disabled:cursor-default has-disabled:opacity-70">
            <input
              ref={checkboxRef}
              type="checkbox"
              checked={checked}
              disabled={disabled}
              aria-invalid={error ? true : undefined}
              aria-describedby={[
                error && `${id}-error`,
                justChanged && `${id}-changed`,
                note && `${id}-note`,
                ...columns.map(([, , columnId]) => columnId),
              ]
                .filter(Boolean)
                .join(" ")}
              className="size-5 shrink-0 accent-primary"
              onChange={onChange}
            />
            {label} 바꾸기
          </label>
        </h3>
        {justChanged && (
          <p id={`${id}-changed`} className="text-caption text-warning">
            방금 바뀜
          </p>
        )}
        {error && (
          <p id={`${id}-error`} className="text-caption text-danger">
            오류: {error}
          </p>
        )}
        {note && (
          <div id={`${id}-note`} className="text-caption text-warning">
            {note}
          </div>
        )}
        {action}
      </div>
      {children}
      <div ref={contentRef} className="grid grid-cols-1 gap-4 md:grid-cols-2 md:gap-6">
        {columns.map(([title, values, columnId]) => (
          <div key={title} id={columnId} className="min-w-0">
            <p className="text-label text-muted">{title}</p>
            <div className={expanded ? "" : `${COLLAPSED} overflow-hidden`}>
              <div data-value>
                <Value values={values} name={name} />
              </div>
            </div>
          </div>
        ))}
      </div>
      {isLong && (
        <div>
          <button
            type="button"
            aria-expanded={expanded}
            aria-label={`${label} 전체 보기`}
            className={buttonClass("secondary")}
            onClick={() => setExpanded(!expanded)}
          >
            전체 보기
          </button>
        </div>
      )}
    </section>
  );
}
