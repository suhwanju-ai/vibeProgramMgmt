import { type ReactNode, type Ref, useId, useRef, useState } from "react";

import { textLinkClass } from "../../components/button-class";
import { SelectField } from "../../components/SelectField";
import { TextField } from "../../components/TextField";
import { useCategories } from "./category";
import { CategorySelect } from "./CategorySelect";
import { addTag, attentionNames, type Conditions } from "./conditions";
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
      hideLabel="md"
      placeholder="태그"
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

const selectWidth = "md:w-32";

interface ProgramFiltersProps extends Omit<TagFieldProps, "tags" | "inputRef"> {
  scope: ListScope;
  /** 맨 앞에 놓는 검색란 */
  search: ReactNode;
  conditions: Conditions;
  tagInputRef: Ref<HTMLInputElement>;
  /** 768px 미만에서만 접힌다. */
  open: boolean;
  onOpenChange: (open: boolean) => void;
}

export function ProgramFilters({
  scope,
  search,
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
    // 접었다 펴도 보이는 순서와 초점 순서가 늘 같다. 태그는 도움말이 길어 줄을 따로 쓴다.
    <div className="flex flex-wrap items-end gap-2 md:items-start">
      <div className="basis-full md:max-w-90 md:min-w-52 md:flex-1 md:basis-0">{search}</div>
      <button
        type="button"
        aria-expanded={open}
        aria-controls={`${panelId} ${panelId}-tags`}
        className="min-h-11 flex-1 cursor-pointer rounded-control border border-line-strong bg-surface px-3 text-label transition-colors hover:bg-paper md:hidden"
        onClick={() => onOpenChange(!open)}
      >
        {count > 0 ? `필터 (${count})` : "필터"}
      </button>
      <div
        id={panelId}
        className={`${open ? "flex" : "hidden"} basis-full flex-col gap-3 md:contents`}
      >
        <div className={selectWidth}>
          <SelectField
            label="종류"
            hideLabel="md"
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
        <div className={selectWidth}>
          <SelectField
            label="상태"
            hideLabel="md"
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
          <div className="md:w-38">
            <SelectField
              label="공개 범위"
              hideLabel="md"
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
        <div className={selectWidth}>
          <CategorySelect
            hideLabel="md"
            value={category_id}
            emptyLabel="모든 분류"
            onChange={(id) => onChange({ category_id: id })}
          />
        </div>
      </div>
      <div className="min-w-0 flex-1 md:ml-auto md:w-36 md:flex-none">
        <SelectField
          label="정렬"
          hideLabel="md"
          value={conditions.sort}
          onChange={(event) => onChange({ sort: event.target.value as Conditions["sort"] })}
        >
          <option value="updated">최근 수정순</option>
          <option value="name">이름순</option>
        </SelectField>
      </div>
      <div
        id={`${panelId}-tags`}
        className={`${open ? "block" : "hidden"} basis-full md:block`}
      >
        <div className="md:max-w-120">
          <TagField tags={tags} onChange={onChange} inputRef={tagInputRef} {...tagProps} />
        </div>
      </div>
    </div>
  );
}

interface AppliedConditionsProps {
  conditions: Conditions;
  /** 등록자 조건에 보일 이름 */
  ownerName?: string;
  onChange: Change;
  onClear: () => void;
  /** 지운 뒤 초점을 둘 조건이 없을 때 */
  onFocusLost: () => void;
}

/** 적용한 조건. 검색어는 입력란에 그대로 보이므로 넣지 않는다. */
export function AppliedConditions({
  conditions,
  ownerName = "선택한 회원",
  onChange,
  onClear,
  onFocusLost,
}: AppliedConditionsProps) {
  const listRef = useRef<HTMLUListElement>(null);
  const { type, status, visibility, category_id, owner_id, attention, tags } = conditions;
  const { selectedName } = useCategories(category_id);

  const items: { key: string; label: string; name: string; rest: Partial<Conditions> }[] = [];
  const push = (key: string, label: string, name: string, rest: Partial<Conditions>) =>
    items.push({ key, label, name, rest });
  if (attention) {
    push("attention", "알림", attentionNames[attention], { attention: "" });
  }
  if (owner_id) push("owner", "등록자", ownerName, { owner_id: "" });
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
