import { type ReactNode, useEffect, useState } from "react";
import { Link } from "react-router";

import { AuthPanel } from "../components/AuthPanel";
import { buttonClass, textLinkClass } from "../components/button-class";
import { PageHeading } from "../components/PageHeading";
import { NewPasswordForm } from "../features/auth/NewPasswordForm";
import type { ResetRequested } from "../features/auth/password-reset";
import { getWaitingToken, receiveResetLinks } from "../features/auth/reset-link";
import { ResetRequestForm } from "../features/auth/ResetRequestForm";

type View =
  | { kind: "request" }
  | { kind: "requested"; result: ResetRequested }
  | { kind: "new-password"; token: string }
  | { kind: "unusable-link" };

function viewForToken(token: string | undefined): View {
  if (token === undefined) return { kind: "request" };
  return token ? { kind: "new-password", token } : { kind: "unusable-link" };
}

const requestedNotices = {
  email: {
    title: "메일을 확인해 주세요",
    extra:
      "메일이 보이지 않으면 스팸함과 입력한 이메일을 확인해 주세요. 새로 요청하면 이전 링크는 쓸 수 없습니다.",
  },
  // 관리자에게 알림이 가지 않으므로 요청이 접수됐다고 쓰지 않는다.
  admin: {
    title: "관리자에게 요청해 주세요",
    extra:
      "관리자가 보내 준 링크를 열면 새 비밀번호를 정할 수 있습니다. 링크는 30분 동안 한 번만 쓸 수 있습니다.",
  },
};

function Actions({ children }: { children: ReactNode }) {
  return <div className="flex flex-col gap-3 md:flex-row">{children}</div>;
}

/** 재설정 요청과 새 비밀번호 저장. 로그인한 회원도 받은 링크를 쓸 수 있다. */
export function ResetPasswordPage() {
  // `step`은 화면 안에서 내용이 바뀐 횟수다. 처음 열 때(0)만 h1로 초점을 옮기지 않는다.
  const [{ view, step }, setCurrent] = useState(() => ({
    view: viewForToken(getWaitingToken()),
    step: 0,
  }));
  const [email, setEmail] = useState("");

  function show(next: View) {
    setCurrent((current) => ({ view: next, step: current.step + 1 }));
  }

  useEffect(
    () =>
      receiveResetLinks((token) =>
        setCurrent(({ step }) => ({ view: viewForToken(token), step: step + 1 })),
      ),
    [],
  );

  const heading = (title: string) => (
    <PageHeading screenName={title} focusOnMount={step > 0}>
      {title}
    </PageHeading>
  );

  // 새 링크를 열면 이전 링크에서 쓰던 양식을 버리도록 `step`을 key로 쓴다.
  if (view.kind === "new-password") {
    return (
      <AuthPanel key={step}>
        <div className="flex flex-col gap-2">
          {heading("새 비밀번호 정하기")}
          <p className="text-muted">저장하면 로그인된 모든 기기에서 로그아웃됩니다.</p>
        </div>
        <NewPasswordForm
          token={view.token}
          onLinkUnusable={() => show({ kind: "unusable-link" })}
        />
      </AuthPanel>
    );
  }

  if (view.kind === "unusable-link") {
    return (
      <AuthPanel key={step}>
        {heading("이 링크는 쓸 수 없습니다")}
        <p>링크가 만료되었거나 이미 사용되었습니다.</p>
        <p className="text-muted">
          방금 비밀번호를 저장했다면 새 비밀번호로 로그인해 보세요.
        </p>
        <Actions>
          <button
            type="button"
            className={buttonClass("primary")}
            onClick={() => show({ kind: "request" })}
          >
            다시 요청
          </button>
          <Link to="/login" className={buttonClass("secondary")}>
            로그인 화면으로
          </Link>
        </Actions>
      </AuthPanel>
    );
  }

  if (view.kind === "requested") {
    const { delivery, message } = view.result;
    const { title, extra } = requestedNotices[delivery];
    return (
      <AuthPanel key={step}>
        {heading(title)}
        <p>{message}</p>
        <p className="text-muted">{extra}</p>
        <Actions>
          <Link to="/login" className={buttonClass("primary")}>
            로그인 화면으로
          </Link>
          {delivery === "email" && (
            <button
              type="button"
              className={buttonClass("secondary")}
              onClick={() => show({ kind: "request" })}
            >
              다시 요청
            </button>
          )}
        </Actions>
      </AuthPanel>
    );
  }

  return (
    <AuthPanel key={step}>
      <div className="flex flex-col gap-2">
        {heading("비밀번호 재설정")}
        <p className="text-muted">가입한 이메일을 입력해 주세요.</p>
        <p className="text-muted">받은 링크가 있다면 링크를 다시 열어 주세요.</p>
      </div>
      <ResetRequestForm
        defaultEmail={email}
        onRequested={(result, requestedEmail) => {
          setEmail(requestedEmail);
          show({ kind: "requested", result });
        }}
      />
      <p>
        <Link to="/login" className={textLinkClass}>
          로그인으로 돌아가기
        </Link>
      </p>
    </AuthPanel>
  );
}
