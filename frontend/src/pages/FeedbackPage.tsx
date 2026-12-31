import { useLocation } from "react-router";

import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { useRecheckMember, useSession } from "../features/auth/session";
import { FeedbackList } from "../features/feedback/FeedbackList";

/** 의견함 (5단계 UX 스펙 6장). RequireMember 아래에서만 연다. */
export function FeedbackPage() {
  const { search } = useLocation();
  useRecheckMember(search);
  const session = useSession();
  if (session.status !== "member") return null;
  return (
    <div className="flex flex-col gap-6">
      <PageHeader
        eyebrow="FEEDBACK INBOX"
        description="내 프로그램에 온 의견에 답하고, 내가 보낸 의견의 답변을 확인합니다."
      >
        <PageHeading screenName="의견함">의견함</PageHeading>
      </PageHeader>
      <FeedbackList me={session.me} />
    </div>
  );
}
