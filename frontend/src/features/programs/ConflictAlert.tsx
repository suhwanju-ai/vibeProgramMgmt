import { type Ref, useEffect, useImperativeHandle, useRef, useState } from "react";

import { buttonClass } from "../../components/button-class";
import {
  osNames,
  type Program,
  statusNames,
  storeNames,
  stores,
  typeNames,
  visibilityNames,
} from "./program";
import {
  compareEdits,
  type FieldKey,
  fieldLabels,
  type ProgramFormValues,
} from "./program-form";

/** 길어서 펼쳐야 보이는 항목 */
const longFields: FieldKey[] = ["description", "features", "usage_guide", "install_guide"];

function describeValue(program: Program, key: FieldKey): string {
  switch (key) {
    case "type":
      return typeNames[program.type];
    case "status":
      return statusNames[program.status];
    case "visibility":
      return visibilityNames[program.visibility];
    case "supported_os":
      return program.supported_os.map((os) => osNames[os]).join(", ");
    case "store_urls":
      return stores
        .filter((store) => program.store_urls[store])
        .map((store) => `${storeNames[store]} ${program.store_urls[store]}`)
        .join(", ");
    case "category_id":
      return program.category?.name ?? "분류 없음";
    case "features":
      return program.features.join("\n");
    case "tags":
    case "tech_stack":
      return program[key].join(", ");
    default:
      return program[key] ?? "";
  }
}

interface ConflictAlertProps {
  base: Program;
  latest: Program;
  /** 충돌을 알았을 때의 입력 */
  values: ProgramFormValues;
  /** 앞서 보냈지만 저장됐는지 모르는 항목 */
  unsettled: FieldKey[];
  onKeep: () => void;
  onDiscard: () => void;
  ref: Ref<HTMLDivElement>;
}

/** 동시 수정 충돌 (UX 스펙 7.3). 나타나면 초점을 받는다. */
export function ConflictAlert({
  base,
  latest,
  values,
  unsettled,
  onKeep,
  onDiscard,
  ref: outerRef,
}: ConflictAlertProps) {
  const ref = useRef<HTMLDivElement>(null);
  useImperativeHandle(outerRef, () => ref.current!);
  useEffect(() => ref.current?.focus(), []);
  const [changes] = useState(() => compareEdits(base, latest, values, unsettled));

  return (
    <div
      ref={ref}
      role="alert"
      tabIndex={-1}
      className="flex flex-col gap-4 rounded-control border border-warning bg-warning-bg p-4 text-warning"
    >
      <h2 className="text-heading">그 사이에 다른 곳에서 내용이 바뀌었습니다</h2>
      {changes.length > 0 && (
        <div>
          <p className="text-label">바뀐 항목</p>
          <ul className="mt-1 flex list-disc flex-col gap-1 pl-5">
            {changes.map(({ key, overlaps }) => {
              const value = describeValue(latest, key) || "비어 있음";
              const long = longFields.includes(key);
              return (
                <li key={key}>
                  {fieldLabels[key]}
                  {!long && (
                    <>
                      : <bdi>{value}</bdi>
                    </>
                  )}
                  {overlaps && " (내가 고친 항목과 겹침)"}
                  {long && (
                    <details>
                      <summary className="min-h-11 cursor-pointer content-center text-label">
                        최신 내용 보기
                      </summary>
                      <p className="whitespace-pre-wrap text-ink">{value}</p>
                    </details>
                  )}
                </li>
              );
            })}
          </ul>
        </div>
      )}
      <div className="flex flex-col gap-3 md:flex-row">
        <button type="button" className={buttonClass("secondary")} onClick={onKeep}>
          내 수정을 유지하고 계속
        </button>
        <button type="button" className={buttonClass("danger")} onClick={onDiscard}>
          내 수정을 버리고 최신 내용 보기
        </button>
      </div>
    </div>
  );
}
