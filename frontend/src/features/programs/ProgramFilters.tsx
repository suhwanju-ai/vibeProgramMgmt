import { useQuery } from "@tanstack/react-query";
import { type Ref, useId, useRef, useState } from "react";

import { textLinkClass } from "../../components/button-class";
import { SelectField } from "../../components/SelectField";
import { TextField } from "../../components/TextField";
import { categoriesQuery } from "./category";
import { addTag, type Conditions } from "./conditions";
import {
  type ListScope,
  programStatuses,
  type ProgramStatus,
  programTypes,
  type ProgramType,
  statusNames,
  typeNames,
  visibilities,
  type Visibility,
  visibilityNames,
} from "./program";

type Change = (patch: Partial<Conditions>) => void;

/** 고른 분류의 이름. 지워졌거나 목록을 받지 못했으면 `알 수 없음`이다. */
function useCategories(selectedId: string) {
  const query = useQuery(categoriesQuery);
  const selected = query.data?.find(({ id }) => id === selectedId);
  return {
    ...query,
    selected,
    selectedName: selected?.name ?? (query.isPending ? "불러오는 중…" : "알 수 없음"),
  };
}

function CategoryField({ value, onChange }: { value: string; onChange: Change }) {
  const { data = [], isError, refetch, selected, selectedName } = useCategories(value);
  const [retried, setRetried] = useState(false);

  if (isError && data.length === 0) {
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
      label="분류"
      value={value}
      // 다시 시도한 버튼이 사라진 자리를 이어받는다.
      autoFocus={retried}
      onChange={(event) => onChange({ category_id: event.target.value })}
    >
      <option value="">모든 분류</option>
      {value && !selected && <option value={value}>{selectedName}</option>}
      {data.map(({ id, name }) => (
        <option key={id} value={id}>
          {name}
        </option>
      ))}
    </SelectField>
  );
}

interface TagFieldProps {
  tags: string[];
  problem: string | undefined;
  onProblem: (problem: string | undefined) => void;
  onChange: Change;
  inputRef: Ref<HTMLInputElement>;
}

function TagField({ tags, problem, onProblem, onChange, inputRef }: TagFieldProps) {
  const [draft, setDraft] = useState("");

  function add() {
    const result = addTag(tags, draft);
    if ("problem" in result) return onProblem(result.problem);
    onProblem(undefined);
    setDraft("");
    if (result.tags !== tags) onChange({ tags: result.tags });
  }

  return (
    <TextField
      ref={inputRef}
      label="태그"
      help="태그 이름 전체를 입력해 주세요. 여러 개면 모두 가진 프로그램만 나옵니다."
      error={problem}
      value={draft}
      autoComplete="off"
      onChange={(event) => {
        setDraft(event.target.value);
        onProblem(undefined);
      }}
      onKeyDown={(event) => {
        // 한글을 조합하는 중의 Enter는 글자를 정하는 것이다.
        if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
        event.preventDefault();
        add();
      }}
      trailing={
        <button
          type="button"
          aria-label="태그 추가"
          className="min-h-11 w-16 shrink-0 cursor-pointer rounded-control border border-line-strong bg-surface text-label transition-colors hover:bg-paper"
          onClick={add}
        >
          추가
        </button>
      }
    />
  );
}

interface ProgramFiltersProps extends Omit<TagFieldProps, "tags" | "inputRef"> {
  scope: ListScope;
  conditions: Conditions;
  tagInputRef: Ref<HTMLInputElement>;
  /** 768px 미만에서만 접힌다. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ProgramFilters({
  scope,
  conditions,
  open,
  onOpenChange,
  onChange,
  tagInputRef,
  ...tagProps
}: ProgramFiltersProps) {
  const panelId = useId();
  const { type, status, visibility, category_id, tags } = conditions;
  const count = [type, status, visibility, category_id].filter(Boolean).length + tags.length;

  return (
    // 펼치면 정렬은 조건 아래로 내려간다. 보이는 순서와 초점 순서가 늘 같다.
    <div className="flex flex-wrap items-end gap-3 md:items-start">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={panelId}
        className="min-h-11 flex-1 cursor-pointer rounded-control border border-line-strong bg-surface px-3 text-label transition-colors hover:bg-paper md:hidden"
        onClick={() => onOpenChange(!open)}
      >
        {count > 0 ? `필터 (${count})` : "필터"}
      </button>
      <div
        id={panelId}
        className={`${open ? "flex" : "hidden"} basis-full flex-col gap-3 md:contents`}
      >
        <div className="md:w-36">
          <SelectField
            label="종류"
            value={type}
            onChange={(event) => onChange({ type: event.target.value as ProgramType | "" })}
          >
            <option value="">모든 종류</option>
            {programTypes.map((value) => (
              <option key={value} value={value}>
                {typeNames[value]}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="md:w-36">
          <SelectField
            label="상태"
            value={status}
            onChange={(event) => onChange({ status: event.target.value as ProgramStatus | "" })}
          >
            <option value="">모든 상태</option>
            {programStatuses.map((value) => (
              <option key={value} value={value}>
                {statusNames[value]}
              </option>
            ))}
          </SelectField>
        </div>
        {scope === "mine" && (
          <div className="md:w-36">
            <SelectField
              label="공개 범위"
              value={visibility}
              onChange={(event) =>
                onChange({ visibility: event.target.value as Visibility | "" })
              }
            >
              <option value="">모든 공개 범위</option>
              {visibilities.map((value) => (
                <option key={value} value={value}>
                  {visibilityNames[value]}
                </option>
              ))}
            </SelectField>
          </div>
        )}
        <div className="md:w-36">
          <CategoryField value={category_id} onChange={onChange} />
        </div>
        <div className="md:min-w-60 md:flex-1">
          <TagField tags={tags} onChange={onChange} inputRef={tagInputRef} {...tagProps} />
        </div>
      </div>
      <div className="min-w-0 flex-1 md:w-36 md:flex-none">
        <SelectField
          label="정렬"
          value={conditions.sort}
          onChange={(event) => onChange({ sort: event.target.value as Conditions["sort"] })}
        >
          <option value="updated">최근 수정순</option>
          <option value="name">이름순</option>
        </SelectField>
      </div>
    </div>
  );
}

interface AppliedConditionsProps {
  conditions: Conditions;
  onChange: Change;
  onClear: () => void;
  /** 지운 뒤 초점을 둘 조건이 없을 때 */
  onFocusLost: () => void;
}

/** 적용한 조건. 검색어는 입력란에 그대로 보이므로 넣지 않는다. */
export function AppliedConditions({
  conditions,
  onChange,
  onClear,
  onFocusLost,
}: AppliedConditionsProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const { type, status, visibility, category_id, tags } = conditions;
  const { selectedName } = useCategories(category_id);

  const items: { key: string; label: string; name: string; rest: Partial<Conditions> }[] = [];
  const push = (key: string, label: string, name: string, rest: Partial<Conditions>) =>
    items.push({ key, label, name, rest });
  if (type) push("type", "종류", typeNames[type], { type: "" });
  if (status) push("status", "상태", statusNames[status], { status: "" });
  if (visibility) {
    push("visibility", "공개 범위", visibilityNames[visibility], { visibility: "" });
  }
  if (category_id) push("category", "분류", selectedName, { category_id: "" });
  for (const tag of tags) {
    push(`tag-${tag}`, "태그", tag, { tags: tags.filter((other) => other !== tag) });
  }
  if (items.length === 0) return null;

  return (
    <div className="flex flex-wrap items-center gap-2">
      <ul ref={listRef} aria-label="적용한 조건" className="contents">
        {items.map(({ key, label, name, rest }, index) => (
          <li key={key} className="max-w-full">
            <button
              type="button"
              aria-label={`${label}: ${name} 조건 지우기`}
              className="flex min-h-11 max-w-full cursor-pointer items-center gap-2 rounded-control border border-line-strong bg-surface px-3 text-left transition-colors hover:bg-paper"
              onClick={() => {
                // 이 버튼이 사라지기 전에 옮긴다.
                const next = listRef.current?.querySelectorAll("button")[index + 1];
                if (next) next.focus();
                else onFocusLost();
                onChange(rest);
              }}
            >
              <span className="min-w-0">
                {label}: <bdi>{name}</bdi>
              </span>
              <span aria-hidden="true">×</span>
            </button>
          </li>
        ))}
      </ul>
      <button
        type="button"
        className={`cursor-pointer px-2 ${textLinkClass}`}
        onClick={() => {
          onFocusLost();
          onClear();
        }}
      >
        조건 모두 지우기
      </button>
    </div>
  );
}
