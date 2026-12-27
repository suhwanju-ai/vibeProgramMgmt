import { useQuery } from "@tanstack/react-query";
import { Link, useLocation, useParams } from "react-router";

import { isNotFound } from "../api/errors";
import { buttonClass } from "../components/button-class";
import { ExternalLink } from "../components/ExternalLink";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { MessageScreen } from "../components/MessageScreen";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import { loginPath } from "../features/auth/next-path";
import { useRecheckMember, useSession } from "../features/auth/session";
import { StatusBadge, SuspendedOwnerBadge, VisibilityBadge } from "../features/programs/badges";
import { DeleteProgram } from "../features/programs/DeleteProgram";
import { ProgramAbout } from "../features/programs/ProgramAbout";
import { ProgramDownloads } from "../features/programs/ProgramDownloads";
import { ProgramIcon } from "../features/programs/ProgramIcon";
import { ProgramInfo } from "../features/programs/ProgramInfo";
import { programQuery, typeNames } from "../features/programs/program";
import { usePageNotice } from "../page-notice";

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

  /** 고칠 수 있을 때만 있다. */
  const member = program.can_edit && session.status === "member" ? session.me : undefined;
  const editPath = `/programs/${program.id}/edit`;

  return (
    <div className="flex flex-col gap-4">
      <div className="flex items-start gap-4">
        <ProgramIcon iconId={program.icon?.id ?? null} name={program.name} size="detail" />
        <div className="min-w-0">
          <p className="text-label text-muted">{typeNames[program.type]}</p>
          <PageHeading screenName={program.name}>
            <bdi>{program.name}</bdi>
          </PageHeading>
        </div>
      </div>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <p>
        <bdi>{program.summary}</bdi>
      </p>
      <p className="flex flex-wrap gap-2">
        <StatusBadge status={program.status} />
        {session.status === "member" && <VisibilityBadge visibility={program.visibility} />}
        {program.owner.suspended && <SuspendedOwnerBadge />}
      </p>
      {(program.website_url !== null || member) && (
        <div className="mt-2 flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center md:gap-6">
          <ExternalLink url={program.website_url} className={buttonClass("primary")} showHost>
            바로 가기
          </ExternalLink>
          {member && (
            <>
              <Link to={editPath} className={buttonClass("secondary")}>
                수정
              </Link>
              {program.github_url !== null && (
                <Link to={`/programs/${program.id}/reimport`} className={buttonClass("secondary")}>
                  다시 정리
                </Link>
              )}
              {/* 잘못 누르지 않게 떨어뜨린다. */}
              <div className="mt-3 md:mt-0">
                <DeleteProgram memberId={member.id} program={program} />
              </div>
            </>
          )}
        </div>
      )}
      <div className="mt-2 grid grid-cols-1 items-start gap-6 lg:grid-cols-[minmax(0,1fr)_20rem]">
        <div className="flex min-w-0 flex-col gap-6">
          <ProgramDownloads program={program} />
          <ProgramAbout program={program} editPath={member && editPath} />
        </div>
        <ProgramInfo program={program} />
      </div>
    </div>
  );
}

export function ProgramPage() {
  const { id = "" } = useParams();
  return <ProgramDetail key={id} id={id} />;
}
