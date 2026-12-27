import { type Ref, useEffect, useImperativeHandle, useRef } from "react";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { DUPLICATE_LIMIT, type DuplicateProgram, typeNames } from "./program";

interface DuplicateAlertProps {
  programs: DuplicateProgram[];
  /** 등록이 아니라 수정인지 */
  editing: boolean;
  confirmLabel?: string;
  fixLabel?: string;
  onConfirm: () => void;
  onFix: () => void;
  ref?: Ref<HTMLDivElement>;
}

/** 같은 GitHub 주소 안내 (UX 스펙 7.2). 나타나면 초점을 받는다. */
export function DuplicateAlert({
  programs,
  editing,
  confirmLabel = editing ? "그래도 저장" : "그래도 등록",
  fixLabel = "주소 고치기",
  onConfirm,
  onFix,
  ref: outerRef,
}: DuplicateAlertProps) {
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(outerRef, () => ref.current!);
  useEffect(() => ref.current?.focus(), []);

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="flex flex-col gap-4 rounded-control border border-warning bg-warning-bg p-4 text-warning"
    >
      <h2 className="text-heading">같은 GitHub 주소로 등록한 프로그램이 있습니다</h2>
      {programs.length > 0 && (
        <ul className="flex list-disc flex-col gap-1 pl-5">
          {programs.map(({ id, name, type, owner }) => (
            <li key={id}>
              <a
                href={`/programs/${encodeURIComponent(id)}`}
                target="_blank"
                rel="noopener noreferrer"
                className={textLinkClass}
              >
                {/* 링크가 flex라 한 덩어리로 묶어야 띄어쓰기가 남는다. */}
                <span className="min-w-0">
                  <bdi>{name}</bdi> · {typeNames[type]} · 등록자 <bdi>{owner.name}</bdi> (새 탭)
                </span>
              </a>
            </li>
          ))}
        </ul>
      )}
      {programs.length >= DUPLICATE_LIMIT && (
        <p>최근 수정한 {DUPLICATE_LIMIT}개까지 표시합니다.</p>
      )}
      <p>
        {editing
          ? "계속하면 같은 주소를 함께 쓰게 됩니다."
          : "계속하면 같은 주소로 하나 더 등록됩니다."}
      </p>
      <div className="flex flex-col gap-3 md:flex-row">
        <button type="button" className={buttonClass("secondary")} onClick={onConfirm}>
          {confirmLabel}
        </button>
        <button type="button" className={buttonClass("secondary")} onClick={onFix}>
          {fixLabel}
        </button>
      </div>
    </div>
  );
}
