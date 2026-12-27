import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useNavigate } from "react-router";

import { LoadingScreen } from "../components/LoadingScreen";
import { dropFormDraft, getFormDraft } from "../features/auth/form-draft";
import { type Me, useRecheckMember, useSession } from "../features/auth/session";
import { type CreatedDraft, ProgramForm } from "../features/programs/ProgramForm";
import { setPageNotice } from "../page-notice";

/** 등록한 뒤 파일을 올리다 로그인이 끝났으면, 두 번 등록하지 않게 수정 화면으로 보낸다. */
function ResumeCreated({ memberId, draft }: { memberId: string; draft: CreatedDraft }) {
  const { createdId, filesLost } = draft;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    dropFormDraft(queryClient);
    setPageNotice(queryClient, {
      memberId,
      message: `프로그램은 등록되었습니다.${filesLost ? " 올리지 못한 파일은 다시 골라 주세요." : ""}`,
    });
    void navigate(`/programs/${createdId}/edit`, { replace: true });
  }, [queryClient, navigate, memberId, createdId, filesLost]);
  return <LoadingScreen />;
}

function NewProgram({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  // 양식에 입력하던 내용일 수도 있다.
  const [draft] = useState(() => getFormDraft<object>(queryClient, me.id, pathname));
  if (draft && "createdId" in draft) {
    return <ResumeCreated memberId={me.id} draft={draft as CreatedDraft} />;
  }
  return <ProgramForm memberId={me.id} storage={me.storage} />;
}

export function NewProgramPage() {
  // 남은 자동 정리 횟수는 한국 시간 0시에 늘어난다.
  useRecheckMember();
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;
  return <NewProgram me={session.me} />;
}
