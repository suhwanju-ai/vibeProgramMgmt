import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link } from "react-router";

import { AuthPanel } from "../components/AuthPanel";
import { PageHeading } from "../components/PageHeading";
import { textLinkClass } from "../components/button-class";
import { ApprovalNotice } from "../features/auth/ApprovalNotice";
import { LoginForm } from "../features/auth/LoginForm";
import { clearLoginNotice, getLoginNotice } from "../features/auth/session";

const notices = {
  "password-changed": {
    message: "비밀번호를 바꿨습니다. 새 비밀번호로 로그인해 주세요.",
    className: "border-success bg-success-bg text-success",
  },
  "session-ended": {
    message: "로그인이 끝났습니다. 다시 로그인해 주세요.",
    className: "border-info bg-info-bg text-info",
  },
};

export function LoginPage() {
  const queryClient = useQueryClient();
  const [view, setView] = useState<"form" | "pending" | "returned">("form");
  // 옮겨 오며 받은 알림은 한 번만 보여 준다.
  const [noticeKind, setNoticeKind] = useState(() => getLoginNotice(queryClient));
  useEffect(() => clearLoginNotice(queryClient), [queryClient]);

  if (view === "pending") {
    return <ApprovalNotice kind="pending" onBackToLogin={() => setView("returned")} />;
  }

  const notice = noticeKind && noticeKind !== "logged-out" ? notices[noticeKind] : undefined;

  return (
    <AuthPanel>
      <PageHeading screenName="로그인" focusOnMount={view === "returned"}>
        로그인
      </PageHeading>
      {notice && (
        <p role="status" className={`rounded-control border p-4 ${notice.className}`}>
          {notice.message}
        </p>
      )}
      <LoginForm
        onPending={() => setView("pending")}
        onFailure={() => setNoticeKind(undefined)}
      />
      <div>
        <p>
          <Link to="/reset-password" className={textLinkClass}>
            비밀번호를 잊으셨나요?
          </Link>
        </p>
        <p>
          계정이 없나요?{" "}
          <Link to="/signup" className={textLinkClass}>
            가입 신청
          </Link>
        </p>
        <p>
          <Link to="/" className={textLinkClass}>
            로그인 없이 둘러보기
          </Link>
        </p>
      </div>
    </AuthPanel>
  );
}
