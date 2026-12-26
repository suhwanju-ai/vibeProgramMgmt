import { useRef, useState } from "react";
import { type UseFormReturn, useWatch } from "react-hook-form";

import { TextField } from "../../components/TextField";
import {
  addItems,
  fieldLabels,
  findItemsError,
  itemRules,
  type ProgramFormValues,
} from "./program-form";

interface ItemsFieldProps {
  form: UseFormReturn<ProgramFormValues>;
  name: keyof typeof itemRules;
  help: string;
  autoFilled?: boolean;
}

/** 여러 개를 하나씩 넣는 입력란(태그, 기술 스택). 넣지 않은 글도 저장할 때 함께 보낸다. */
export function ItemsField({ form, name, help, autoFilled }: ItemsFieldProps) {
  const { control, setValue, setError, trigger, formState } = form;
  const draftName = `${name}_draft` as const;
  const items = useWatch({ control, name });
  const draft = useWatch({ control, name: draftName });
  const [message, setMessage] = useState("");
  const inputRef = useRef<HTMLInputElement>(null);

  const label = fieldLabels[name];
  const rule = itemRules[name];
  const error = formState.errors[name]?.message;

  function change(nextItems: string[], nextDraft: string) {
    setValue(name, nextItems);
    setValue(draftName, nextDraft);
    if (error) void trigger(name);
  }

  function add(text: string) {
    if (!text.replaceAll(",", "").trim()) return change(items, "");
    const next = addItems(items, text);
    const problem = findItemsError(next, rule);
    if (problem) {
      // 넣지 못한 글은 고칠 수 있게 남긴다.
      setValue(draftName, text);
      setError(name, { type: "limit", message: problem });
      return;
    }
    const added = next.slice(items.length);
    change(next, "");
    setMessage(
      added.length === 0
        ? "이미 넣은 항목입니다."
        : `${added.join(", ")}을(를) 넣었습니다. ${rule.count}개 중 ${next.length}개.`,
    );
  }

  function remove(index: number) {
    const next = items.filter((_, other) => other !== index);
    change(next, draft);
    setMessage(`${items[index]}을(를) 지웠습니다. ${rule.count}개 중 ${next.length}개.`);
    inputRef.current?.focus();
  }

  return (
    <div data-field={name} className="flex flex-col gap-2">
      <TextField
        ref={inputRef}
        autoFilled={autoFilled}
        label={label}
        help={help}
        error={error}
        value={draft}
        autoComplete="off"
        onChange={(event) => {
          const { value } = event.target;
          // 한글을 조합하는 중에 값을 바꾸면 마지막 글자가 두 번 들어간다.
          const composing = (event.nativeEvent as InputEvent).isComposing;
          if (value.includes(",") && !composing) add(value);
          else change(items, value);
        }}
        onCompositionEnd={(event) => {
          if (event.currentTarget.value.includes(",")) add(event.currentTarget.value);
        }}
        onKeyDown={(event) => {
          if (event.key !== "Enter" || event.nativeEvent.isComposing) return;
          event.preventDefault();
          add(draft);
        }}
        trailing={
          <button
            type="button"
            aria-label={`${label} 추가`}
            className="min-h-11 w-16 shrink-0 cursor-pointer rounded-control border border-line-strong bg-surface text-label transition-colors hover:bg-paper"
            onClick={() => {
              add(draft);
              inputRef.current?.focus();
            }}
          >
            추가
          </button>
        }
      />
      {items.length > 0 && (
        <ul aria-label={`넣은 ${label}`} className="flex flex-wrap gap-2">
          {items.map((item, index) => (
            <li
              key={`${index}-${item}`}
              className="flex max-w-full items-center rounded-control border border-line-strong pl-3"
            >
              <bdi className="min-w-0">{item}</bdi>
              <button
                type="button"
                aria-label={`${item} 삭제`}
                className="grid size-11 shrink-0 cursor-pointer place-items-center rounded-control transition-colors hover:bg-paper"
                onClick={() => remove(index)}
              >
                <span aria-hidden="true">×</span>
              </button>
            </li>
          ))}
        </ul>
      )}
      <p role="status" className="text-caption text-muted">
        {message}
      </p>
    </div>
  );
}
