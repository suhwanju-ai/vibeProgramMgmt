import { useState } from "react";

import { AuthPanel } from "../components/AuthPanel";
import { PageHeading } from "../components/PageHeading";
import { ApprovalNotice } from "../features/auth/ApprovalNotice";
import { SignupForm } from "../features/auth/SignupForm";

/**
 * 가입. `이미 계정이 있나요? 로그인` 링크와 로그인한 회원을 `/`로 보내는 처리는
 * 로그인 화면과 세션을 만드는 #3에서 더한다.
 */
export function SignupPage() {
  const [submitted, setSubmitted] = useState(false);

  if (submitted) return <ApprovalNotice kind="submitted" />;

  return (
    <AuthPanel>
      <div className="flex flex-col gap-2">
        <PageHeading screenName="가입 신청">가입 신청</PageHeading>
        <p className="text-muted">관리자가 승인하면 로그인할 수 있습니다.</p>
      </div>
      <SignupForm onSubmitted={() => setSubmitted(true)} />
    </AuthPanel>
  );
}
