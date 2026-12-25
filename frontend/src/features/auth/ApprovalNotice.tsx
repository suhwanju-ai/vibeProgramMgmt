import { Link } from "react-router";

import { AuthPanel } from "../../components/AuthPanel";
import { buttonClass } from "../../components/button-class";
import { PageHeading } from "../../components/PageHeading";

const notices = {
  /** 가입 신청 직후. 덧붙임은 모두에게 보여 주므로 가입 여부를 드러내지 않는다. */
  submitted: {
    title: "가입 신청을 받았습니다",
    body: "관리자가 승인하면 로그인할 수 있습니다. 승인 알림은 따로 보내지 않으니 나중에 로그인해 확인해 주세요.",
    extra:
      "이미 가입한 이메일이라면 기존 계정은 바뀌지 않습니다. 원래 비밀번호로 로그인해 주세요.",
  },
  /** 로그인했을 때 `ACCOUNT_PENDING`. */
  pending: {
    title: "승인을 기다리고 있습니다",
    body: "관리자가 아직 가입을 승인하지 않았습니다. 승인 알림은 따로 보내지 않으니 나중에 다시 로그인해 주세요.",
    extra: undefined,
  },
};

interface ApprovalNoticeProps {
  kind: keyof typeof notices;
  /** 이미 로그인 화면이면 이동하는 대신 양식으로 되돌린다. */
  onBackToLogin?: () => void;
}

/** 양식 자리에 바꿔 놓는 승인 대기 안내 */
export function ApprovalNotice({ kind, onBackToLogin }: ApprovalNoticeProps) {
  const { title, body, extra } = notices[kind];

  return (
    <AuthPanel>
      <PageHeading screenName={title} focusOnMount>
        {title}
      </PageHeading>
      <p>{body}</p>
      {extra && <p className="text-muted">{extra}</p>}
      {onBackToLogin ? (
        <button type="button" className={buttonClass("primary")} onClick={onBackToLogin}>
          로그인 화면으로
        </button>
      ) : (
        <Link to="/login" className={buttonClass("primary")}>
          로그인 화면으로
        </Link>
      )}
    </AuthPanel>
  );
}
