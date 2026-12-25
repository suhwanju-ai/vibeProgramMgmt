import { useState } from "react";

import { TextField, type TextFieldProps } from "./TextField";

interface PasswordFieldProps extends Omit<TextFieldProps, "type" | "trailing"> {
  /** 표시 버튼의 이름에 쓰는 말 */
  valueName?: string;
}

/** 비밀번호처럼 가려서 입력하는 값 */
export function PasswordField({ valueName = "비밀번호", ...props }: PasswordFieldProps) {
  const [visible, setVisible] = useState(false);

  return (
    <TextField
      {...props}
      type={visible ? "text" : "password"}
      autoCapitalize="none"
      spellCheck={false}
      trailing={
        <button
          type="button"
          aria-label={`${valueName} 표시`}
          aria-pressed={visible}
          className="min-h-11 w-16 shrink-0 cursor-pointer rounded-control border border-line-strong bg-surface text-label transition-colors hover:bg-paper"
          onClick={() => setVisible(!visible)}
        >
          {visible ? "숨기기" : "표시"}
        </button>
      }
    />
  );
}
