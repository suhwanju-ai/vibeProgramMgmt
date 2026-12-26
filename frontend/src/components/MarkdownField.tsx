import { useState } from "react";

import { buttonClass } from "./button-class";
import { SafeMarkdown } from "./SafeMarkdown";
import { TextAreaField, type TextAreaFieldProps } from "./TextAreaField";

interface MarkdownFieldProps extends Omit<TextAreaFieldProps, "action" | "preview"> {
  /** 미리보기에 쓸 지금 입력값. 저장할 때와 같게 다듬어 준다. */
  readValue: () => string;
  /** 저장을 시도한 횟수. 오류가 나면 고칠 수 있게 입력으로 되돌린다. */
  attempts: number;
}

/** 미리보기가 있는 Markdown 입력 (UX 스펙 6.3) */
export function MarkdownField({ readValue, attempts, ...field }: MarkdownFieldProps) {
  const [previewing, setPreviewing] = useState(false);
  const [seenAttempts, setSeenAttempts] = useState(attempts);
  // 양식이 첫 오류로 초점을 옮기기 전에 입력란이 보여야 하므로 effect가 아니라 그릴 때 되돌린다.
  if (attempts !== seenAttempts) {
    setSeenAttempts(attempts);
    if (field.error) setPreviewing(false);
  }
  const text = previewing ? readValue() : "";

  return (
    <TextAreaField
      {...field}
      action={
        <button
          type="button"
          aria-pressed={previewing}
          aria-label={`${field.label} 미리보기`}
          className={buttonClass(previewing ? "primary" : "secondary")}
          onClick={() => setPreviewing(!previewing)}
        >
          미리보기
        </button>
      }
      preview={
        previewing && (
          <div
            role="region"
            aria-label={`${field.label} 미리보기 결과`}
            className="min-h-32 rounded-control border border-line bg-surface p-4"
          >
            <SafeMarkdown
              whenEmpty={
                <p className="text-muted">
                  {text.trim()
                    ? "보여 줄 내용이 없습니다. HTML과 이미지는 표시되지 않습니다."
                    : "입력한 내용이 없습니다."}
                </p>
              }
            >
              {text}
            </SafeMarkdown>
          </div>
        )
      }
    />
  );
}
