import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { useLocation, useNavigate, useParams } from "react-router";

import { isNotFound } from "../api/errors";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { dropFormDraft, getFormDraft } from "../features/auth/form-draft";
import { type Me, useRecheckMember, useSession } from "../features/auth/session";
import { NewVersionForm, type ReleasedDraft } from "../features/versions/NewVersionForm";
import { programToReleaseQuery } from "../features/versions/versions";
import { setPageNotice } from "../page-notice";
import { ForbiddenPage } from "./ForbiddenPage";
import { NotFoundPage } from "./NotFoundPage";

interface NewVersionProps {
  me: Me;
  id: string;
}

/** 만든 뒤 파일을 올리다 로그인이 끝났으면, 두 번 만들지 않게 수정 화면으로 보낸다. */
function ResumeReleased({ me, id, draft }: NewVersionProps & { draft: ReleasedDraft }) {
  const { released, filesLost } = draft;
  const queryClient = useQueryClient();
  const navigate = useNavigate();
  useEffect(() => {
    dropFormDraft(queryClient);
    setPageNotice(queryClient, {
      memberId: me.id,
      message: `${released}${filesLost ? " 올리지 못한 파일은 다시 골라 주세요." : ""}`,
    });
    void navigate(`/programs/${id}/edit`, { replace: true });
  }, [queryClient, navigate, me.id, id, released, filesLost]);
  return <LoadingScreen />;
}

function ReleaseProgram({ me, id }: NewVersionProps) {
  useRecheckMember();
  const expectHeading = useExpectHeading();
  const { data: program, error, refetch } = useQuery(programToReleaseQuery(id));

  if (program) {
    return program.can_edit ? <NewVersionForm me={me} program={program} /> : <ForbiddenPage />;
  }
  if (isNotFound(error)) return <NotFoundPage />;
  if (error) {
    return (
      <ErrorScreen
        error={error}
        onRetry={() => {
          expectHeading();
          void refetch();
        }}
      />
    );
  }
  return <LoadingScreen />;
}

function NewVersion({ me, id }: NewVersionProps) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  // 양식에 입력하던 내용일 수도 있다.
  const [draft] = useState(() => getFormDraft<object>(queryClient, me.id, pathname));
  if (draft && "released" in draft) {
    return <ResumeReleased me={me} id={id} draft={draft as ReleasedDraft} />;
  }
  return <ReleaseProgram me={me} id={id} />;
}

export function NewVersionPage() {
  const { id = "" } = useParams();
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;
  return <NewVersion key={id} me={session.me} id={id} />;
}
