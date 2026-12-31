import { type Ref, useState } from "react";

import { textLinkClass } from "../../components/button-class";
import { SelectField } from "../../components/SelectField";
import { useCategories } from "./category";

interface CategorySelectProps {
  /** 고른 분류의 ID. 고르지 않았으면 빈 글자다. */
  value: string;
  onChange: (id: string) => void;
  /** 고르지 않았을 때의 말 */
  emptyLabel: string;
  error?: string;
  hideLabel?: "always" | "md";
  ref?: Ref<HTMLSelectElement>;
}

/** 목록의 조건과 등록·수정 양식이 함께 쓰는 분류 선택. 목록을 받지 못해도 고른 값은 그대로다. */
export function CategorySelect({
  value,
  onChange,
  emptyLabel,
  error,
  hideLabel,
  ref,
}: CategorySelectProps) {
  const { data = [], isError, refetch, selected, selectedName } = useCategories(value);
  const [retried, setRetried] = useState(false);

  // 고른 분류가 거절됐으면 목록이 없어도 비울 수 있어야 한다.
  if (isError && data.length === 0 && !error) {
    return (
      <div>
        <p className="text-label">분류</p>
        <p role="alert" className="mt-1 text-caption text-danger">
          분류를 불러오지 못했습니다.
        </p>
        <button
          type="button"
          className={`cursor-pointer ${textLinkClass}`}
          onClick={() => {
            setRetried(true);
            void refetch();
          }}
        >
          다시 시도<span className="sr-only">: 분류</span>
        </button>
      </div>
    );
  }
  return (
    <SelectField
      ref={ref}
      label="분류"
      hideLabel={hideLabel}
      value={value}
      error={error}
      // 다시 시도한 버튼이 사라진 자리를 이어받는다.
      autoFocus={retried}
      onChange={(event) => onChange(event.target.value)}
    >
      <option value="">{emptyLabel}</option>
      {value && !selected && <option value={value}>{selectedName}</option>}
      {data.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </SelectField>
  );
}
