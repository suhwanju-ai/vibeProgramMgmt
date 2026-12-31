import { useQuery } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useLocation, useParams } from "react-router";

import { isNotFound } from "../api/errors";
import { buttonClass } from "../components/button-class";
import { ExternalLink } from "../components/ExternalLink";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { Icon } from "../components/Icon";
import { MessageScreen } from "../components/MessageScreen";
import { Eyebrow } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { StatusNotice } from "../components/StatusNotice";
import { useAnnouncer } from "../components/use-announcer";
import { formatDate } from "../datetime";
import { loginPath } from "../features/auth/next-path";
import { useRecheckMember, useSession } from "../features/auth/session";
import { ProgramFeedback } from "../features/feedback/ProgramFeedback";
import { StatusBadge, SuspendedOwnerBadge, VisibilityBadge } from "../features/programs/badges";
import { DeleteProgram } from "../features/programs/DeleteProgram";
import { favoriteMessages, useFavorite } from "../features/programs/favorites";
import { ProgramAbout } from "../features/programs/ProgramAbout";
import { ProgramDownloads } from "../features/programs/ProgramDownloads";
import { ProgramIcon } from "../features/programs/ProgramIcon";
import { ProgramInfo } from "../features/programs/ProgramInfo";
import {
  type Program,
  programQuery,
  type ProgramType,
  reportView,
  typeNames,
} from "../features/programs/program";
import { UsageStats } from "../features/programs/UsageStats";
import { usePageNotice } from "../page-notice";

const typeEyebrows: Record<ProgramType, string> = {
  website: "WEBSITE",
  local: "LOCAL PROGRAM",
  app: "APP",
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

/** 화면을 열어 프로그램을 받은 뒤 한 번만 알린다. 저절로 다시 받아도 또 보내지 않는다. */
function useViewReport(id: string, received: boolean) {
  const reported = useRef(false);
  useEffect(() => {
    if (!received || reported.current) return;
    reported.current = true;
    reportView(id);
  }, [id, received]);
}

/** 어두운 머리의 버튼들. 웹사이트 주소가 없는 방문자에게는 없다. */
function ProgramActions({ program, editPath }: { program: Program; editPath: string }) {
  const session = useSession();
  const { announce, region } = useAnnouncer();
  const favorite = useFavorite(program, (result) => {
    if (result !== "gone") announce(favoriteMessages[result]);
  });
  // 볼 수 없게 됐으면 곧 상세를 다시 받아 404 화면으로 바뀐다.
  const problem = favorite.gone ? favoriteMessages.gone : favorite.problem;
  const me = session.status === "member" ? session.me : undefined;
  if (program.website_url === null && !me) return null;
  return (
    <>
      <div className="mt-1 flex flex-col gap-3 md:flex-row md:flex-wrap md:items-center">
        <ExternalLink
          url={program.website_url}
          className={buttonClass("accent")}
          showHost
          hostClass="text-hero-text"
        >
          <Icon name="outward" className="size-4" />
          바로 가기
        </ExternalLink>
        {me && (
          <button
            {...favorite.buttonProps}
            className={`aria-disabled:cursor-default ${buttonClass("secondary")}`}
          >
            <Icon
              name="star"
              filled={favorite.pressed}
              className={`size-4.5 ${favorite.pressed ? "text-primary" : ""}`}
            />
            즐겨찾기
          </button>
        )}
        {me && program.can_edit && (
          <>
            <Link to={editPath} className={buttonClass("secondary")}>
              수정
            </Link>
            <Link to={`/programs/${program.id}/reimport`} className={buttonClass("secondary")}>
              다시 정리
            </Link>
            {/* 잘못 누르지 않게 떨어뜨린다. */}
            <div className="mt-3 md:mt-0 md:ml-6">
              <DeleteProgram memberId={me.id} program={program} />
            </div>
          </>
        )}
      </div>
      {problem && (
        <p
          role="alert"
          className="rounded-control border border-danger bg-danger-bg p-4 text-danger"
        >
          {problem}
        </p>
      )}
      {me && region}
    </>
  );
}

function ProgramDetail({ id }: { id: string }) {
  useRecheckMember();
  const session = useSession();
  const notice = usePageNotice();
  const expectHeading = useExpectHeading();
  const [writingFeedback, setWritingFeedback] = useState(false);
  const { data: program, error, refetch } = useQuery({
    ...programQuery(id),
    // 그사이 지워졌으면 화면이 404로 바뀌어 쓰던 의견을 잃는다.
    refetchOnWindowFocus: !writingFeedback,
    refetchOnReconnect: !writingFeedback,
  });
  useViewReport(id, program !== undefined && !isNotFound(error));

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

  const canEdit = program.can_edit && session.status === "member";
  const editPath = `/programs/${program.id}/edit`;

  return (
    <div className="flex flex-col gap-4">
      <Eyebrow>{`PROGRAM DETAIL · ${typeEyebrows[program.type]}`}</Eyebrow>
      {notice && <StatusNotice tone={notice.tone}>{notice.message}</StatusNotice>}
      <div className="hero-rings flex flex-col gap-4 rounded-panel bg-hero p-5 text-white md:p-6.5">
        <p className="flex flex-wrap gap-2">
          <StatusBadge status={program.status} />
          {session.status === "member" && <VisibilityBadge visibility={program.visibility} />}
          {program.owner.suspended && <SuspendedOwnerBadge />}
        </p>
        <div className="flex items-start gap-4">
          <ProgramIcon iconId={program.icon?.id ?? null} name={program.name} size="detail" />
          <div className="min-w-0">
            <p className="text-caption text-hero-text">{typeNames[program.type]}</p>
            <PageHeading screenName={program.name}>
              <bdi>{program.name}</bdi>
            </PageHeading>
          </div>
        </div>
        <p className="text-hero-text">
          <bdi>{program.summary}</bdi>
        </p>
        <ProgramActions program={program} editPath={editPath} />
        <ul className="flex flex-wrap gap-x-6 gap-y-1 text-caption text-hero-text">
          <li>
            등록자 <bdi>{program.owner.name}</bdi>
          </li>
          <li>{formatDate(program.updated_at)} 수정</li>
          {program.version && (
            <li>
              버전 <bdi>{program.version}</bdi>
            </li>
          )}
        </ul>
      </div>
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17.5rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <ProgramDownloads program={program} />
          <ProgramAbout program={program} editPath={canEdit ? editPath : undefined} />
          <ProgramFeedback program={program} onWritingChange={setWritingFeedback} />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          <UsageStats program={program} />
          <ProgramInfo program={program} />
        </div>
      </div>
    </div>
  );
}

export function ProgramPage() {
  const { id = "" } = useParams();
  return <ProgramDetail key={id} id={id} />;
}
