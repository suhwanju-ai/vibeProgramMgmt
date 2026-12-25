import type { ReactNode } from "react";

/** 가입, 로그인, 비밀번호 재설정 화면의 가운데 패널. 좁은 화면에서는 테두리와 배경이 없다. */
export function AuthPanel({ children }: { children: ReactNode }) {
  return (
    <div className="mx-auto flex w-full max-w-auth flex-col gap-6 md:my-8 md:rounded-panel md:border md:border-line md:bg-surface md:p-8">
      {children}
    </div>
  );
}
