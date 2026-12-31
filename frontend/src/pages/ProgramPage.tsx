import { useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { Link, useBlocker, useLocation, useParams } from "react-router";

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
import type { FormHandle } from "../features/admin/SaveNotice";
import { loginPath } from "../features/auth/next-path";
import { isSignedIn, useRecheckMember, useSession } from "../features/auth/session";
import { ChecksPanel } from "../features/checks/ChecksPanel";
import { ProgramTodos } from "../features/checks/ProgramTodos";
import { LEAVE_FEEDBACK_TITLE } from "../features/feedback/FeedbackForm";
import { ProgramFeedback } from "../features/feedback/ProgramFeedback";
import { LeaveDialog } from "../features/feedback/unsent-input";
import { StatusBadge, SuspendedOwnerBadge, VisibilityBadge } from "../features/programs/badges";
import { DeleteProgram } from "../features/programs/DeleteProgram";
import { favoriteMessages, useFavorite } from "../features/programs/favorites";
import { ProgramAbout } from "../features/programs/ProgramAbout";
import { ProgramDownloads } from "../features/programs/ProgramDownloads";
import { ProgramIcon } from "../features/programs/ProgramIcon";
import { ProgramInfo } from "../features/programs/ProgramInfo";
import {
  asksForVersions,
  type Program,
  programQuery,
  type ProgramType,
  reportView,
  typeNames,
  wasProgramDeleted,
} from "../features/programs/program";
import { UsageStats } from "../features/programs/UsageStats";
import { LEAVE_VERSION_TITLE, VersionHistory } from "../features/versions/VersionHistory";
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

/**
 * 저장하지 않은 의견이나 버전이 있을 때 떠나면 묻는다. 라우터는 이동을 막는 곳을 하나만 받으므로
 * 양식마다 두지 않고 여기서 함께 본다.
 */
function useLeaveQuestion(id: string, writing: boolean) {
  const queryClient = useQueryClient();
  const feedbackRef = useRef<FormHandle>(null);
  const versionRef = useRef<FormHandle>(null);
  /** 막힌 순간에 잃을 것. 묻는 동안 글이 바뀌지 않게 한다. */
  const title = useRef(LEAVE_VERSION_TITLE);

  // 로그인이 끝나 옮길 때는 묻지 않는다. 입력은 양식이 남긴다.
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    if (currentLocation.pathname === nextLocation.pathname) return false;
    if (wasProgramDeleted(nextLocation, id) || !isSignedIn(queryClient)) return false;
    const losesVersion = versionRef.current?.isDirty() ?? false;
    title.current = losesVersion ? LEAVE_VERSION_TITLE : LEAVE_FEEDBACK_TITLE;
    return losesVersion || (feedbackRef.current?.isDirty() ?? false);
  });
  // 보내는 중에 떠나려다 멈춘 이동. 보내져서 양식이 닫혔으면 물을 것이 없으므로 이 화면에 남는다.
  useEffect(() => {
    if (!writing && blocker.state === "blocked") blocker.reset();
  }, [writing, blocker]);

  return {
    feedbackRef,
    versionRef,
    leaveDialog: writing && blocker.state === "blocked" && (
      <LeaveDialog
        title={title.current}
        onLeave={() => blocker.proceed()}
        onStay={() => blocker.reset()}
      />
    ),
  };
}

function ProgramDetail({ id }: { id: string }) {
  useRecheckMember();
  const session = useSession();
  const notice = usePageNotice();
  const expectHeading = useExpectHeading();
  const [writingFeedback, setWritingFeedback] = useState(false);
  const [editingVersion, setEditingVersion] = useState(false);
  const writing = writingFeedback || editingVersion;
  const { feedbackRef, versionRef, leaveDialog } = useLeaveQuestion(id, writing);
  const versionsHeadingRef = useRef<HTMLHeadingElement>(null);
  const showVersions = () => versionsHeadingRef.current?.focus();
  const { data: program, error, refetch } = useQuery({
    ...programQuery(id),
    // 그사이 지워졌으면 화면이 404로 바뀌어 쓰던 글을 잃는다.
    refetchOnWindowFocus: !writing,
    refetchOnReconnect: !writing,
  });
  useViewReport(id, program !== undefined && !isNotFound(error));

  // 수정 화면의 링크로 왔으면 h1 대신 변경 이력으로 간다. h1로 옮기는 것은 layout effect라 먼저 돈다.
  const [wantsVersions] = useState(asksForVersions(useLocation()));
  const received = program !== undefined;
  useEffect(() => {
    if (wantsVersions && received) versionsHeadingRef.current?.focus();
  }, [wantsVersions, received]);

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

  const editor = program.can_edit && session.status === "member" ? session.me : undefined;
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
      {editor && <ProgramTodos key={editor.id} memberId={editor.id} program={program} />}
      <div className="grid grid-cols-1 items-start gap-4 lg:grid-cols-[minmax(0,1fr)_17.5rem]">
        <div className="flex min-w-0 flex-col gap-4">
          <ProgramDownloads program={program} onShowVersions={showVersions} />
          <ProgramAbout program={program} editPath={editor && editPath} />
          {(program.version_count > 0 || editor) && (
            <VersionHistory
              // 다른 탭에서 사람이 바뀌면 이전 사람이 입력하던 내용도 버린다.
              key={editor?.id ?? ""}
              program={program}
              editorId={editor?.id}
              headingRef={versionsHeadingRef}
              formRef={versionRef}
              onEditingChange={setEditingVersion}
            />
          )}
          <ProgramFeedback
            program={program}
            formRef={feedbackRef}
            onWritingChange={setWritingFeedback}
          />
        </div>
        <div className="flex min-w-0 flex-col gap-4">
          {editor && <ChecksPanel key={editor.id} memberId={editor.id} program={program} />}
          <UsageStats program={program} />
          <ProgramInfo program={program} onShowVersions={showVersions} />
        </div>
      </div>
      {leaveDialog}
    </div>
  );
}

export function ProgramPage() {
  const { id = "" } = useParams();
  return <ProgramDetail key={id} id={id} />;
}
