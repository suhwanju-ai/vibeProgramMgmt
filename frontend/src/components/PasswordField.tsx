import { useState } from "react";

import { TextField, type TextFieldProps } from "./TextField";

export function PasswordField(props: Omit<TextFieldProps, "type" | "trailing">) {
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
          aria-label="비밀번호 표시"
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
