import type { ReactNode } from "react";
import { type Control, useWatch } from "react-hook-form";

import { Icon } from "../../components/Icon";
import { Panel } from "../../components/Panel";
import type { ProgramFormValues } from "./program-form";

interface FormChecklistProps {
  control: Control<ProgramFormValues>;
  editing: boolean;
  children?: ReactNode;
}

/** 꼭 필요한 항목을 채웠는지 보여 준다. 형식이 맞는지는 보낼 때 입력란에서 알린다. */
export function FormChecklist({ control, editing, children }: FormChecklistProps) {
  const { type, name, summary, status, visibility, website_url } = useWatch({ control });
  const isFilled = (value: string | undefined) => Boolean(value?.trim());
  const items = [
    {
      done: isFilled(name) && isFilled(type),
      yes: "이름과 종류를 입력했어요",
      no: "이름과 종류를 입력해 주세요",
    },
    {
      done: isFilled(summary),
      yes: "한 줄 소개를 작성했어요",
      no: "한 줄 소개를 작성해 주세요",
    },
    { done: isFilled(status), yes: "상태를 선택했어요", no: "상태를 선택해 주세요" },
    {
      done: isFilled(visibility),
      yes: "공개 범위를 선택했어요",
      no: "공개 범위를 선택해 주세요",
    },
    ...(type === "website"
      ? [
          {
            done: isFilled(website_url),
            yes: "접속 주소를 입력했어요",
            no: "접속 주소를 입력해 주세요",
          },
        ]
      : []),
  ];
  return (
    <Panel
      title={editing ? "저장 전 확인" : "등록 전 확인"}
      description={editing ? "필수 정보" : "필수 정보와 업로드 현황"}
    >
      <ul className="flex flex-col divide-y divide-line">
        {items.map(({ done, yes, no }) => (
          <li key={yes} className="flex items-center gap-2 py-2 text-caption">
            {done ? (
              <Icon name="check" className="size-4 text-primary" />
            ) : (
              <span
                aria-hidden="true"
                className="m-0.5 size-3 shrink-0 rounded-full border-2 border-line-strong"
              />
            )}
            <span className={done ? "" : "text-muted"}>{done ? yes : no}</span>
          </li>
        ))}
      </ul>
      {children}
    </Panel>
  );
}
