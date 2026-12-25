import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";

import { isNotFound } from "../api/errors";
import { buttonClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { MessageScreen } from "../components/MessageScreen";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import { loginPath } from "../features/auth/next-path";
import { useRecheckMember, useSession } from "../features/auth/session";
import { DeleteProgram } from "../features/programs/DeleteProgram";
import {
  programQuery,
  type ProgramStatus,
  statusNames,
  typeNames,
  visibilityNames,
} from "../features/programs/program";
import { usePageNotice } from "../page-notice";

const statusClasses: Record<ProgramStatus, string> = {
  developing: "bg-info-bg text-info",
  operating: "bg-success-bg text-success",
  stopped: "bg-warning-bg text-warning",
};

/** 없는 프로그램과 볼 수 없는 프로그램에 똑같이 보여 준다. */
function ProgramNotFound({ focusOnMount }: { focusOnMount: boolean }) {
  const session = useSession();
  const location = useLocation();
  const isVisitor = session.status === "visitor";
  return (
    <MessageScreen
      title="페이지를 찾을 수 없습니다"
      focusOnMount={focusOnMount}
      description={
        <>
          <p>주소가 바뀌었거나 볼 수 없는 페이지입니다.</p>
          {isVisitor && <p>로그인하면 볼 수 있는 프로그램일 수도 있습니다.</p>}
        </>
      }
      actions={
        <>
          {isVisitor && (
            <Link to={loginPath(location)} className={buttonClass("primary")}>
              로그인
            </Link>
          )}
          <Link to="/" className={buttonClass(isVisitor ? "secondary" : "primary")}>
            홈으로
          </Link>
        </>
      }
    />
  );
}

/** 상세의 기본형. 나머지 정보와 받기 버튼은 #12에서 더한다. */
function ProgramDetail({ id }: { id: string }) {
  useRecheckMember();
  const session = useSession();
  const notice = usePageNotice();
  const expectHeading = useExpectHeading();
  const { data: program, error, refetch } = useQuery(programQuery(id));

  // 보던 중에 지워지거나 볼 수 없게 됐으면 받아 둔 내용도 보여 주지 않는다.
  if (isNotFound(error)) return <ProgramNotFound focusOnMount={program !== undefined} />;
  if (!program) {
    if (!error) return <LoadingScreen />;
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

  return (
    <div className="flex flex-col gap-4">
      <div>
        <p className="text-label text-muted">{typeNames[program.type]}</p>
        <PageHeading screenName={program.name}>
          <bdi>{program.name}</bdi>
        </PageHeading>
      </div>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <p>
        <bdi>{program.summary}</bdi>
      </p>
      <p className="flex flex-wrap gap-2">
        <span
          className={`rounded-control px-3 py-1 text-label ${statusClasses[program.status]}`}
        >
          {statusNames[program.status]}
        </span>
        {/* 방문자에게는 모두 전체 공개이므로 보여 주지 않는다. */}
        {session.status === "member" && (
          <span className="rounded-control border border-line-strong px-3 py-1 text-label">
            {visibilityNames[program.visibility]}
          </span>
        )}
      </p>
      {program.can_edit && session.status === "member" && (
        <div className="mt-2 flex flex-col gap-6 md:flex-row">
          <Link to={`/programs/${program.id}/edit`} className={buttonClass("secondary")}>
            수정
          </Link>
          <DeleteProgram memberId={session.me.id} program={program} />
        </div>
      )}
    </div>
  );
}

export function ProgramPage() {
  const { id = "" } = useParams();
  return <ProgramDetail key={id} id={id} />;
}
