import { useState } from "react";
import { Link } from "react-router";

import { AuthPanel } from "../components/AuthPanel";
import { textLinkClass } from "../components/button-class";
import { PageHeading } from "../components/PageHeading";
import { ApprovalNotice } from "../features/auth/ApprovalNotice";
import { SignupForm } from "../features/auth/SignupForm";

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
      <div>
        <p>
          이미 계정이 있나요?{" "}
          <Link to="/login" className={textLinkClass}>
            로그인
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
