import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link, useParams } from "react-router";

import { ApiError, isNotFound } from "../api/errors";
import { buttonClass, textLinkClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { MessageScreen } from "../components/MessageScreen";
import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { type Me, useRecheckMember, useSession } from "../features/auth/session";
import type { FinishedJob } from "../features/imports/compare";
import { applyImportKey, Comparison } from "../features/imports/Comparison";
import { ReimportPanel } from "../features/imports/ReimportPanel";
import { useImportJob } from "../features/imports/use-import-job";
import { type Program, programQuery } from "../features/programs/program";
import { ForbiddenPage } from "./ForbiddenPage";
import { NotFoundPage } from "./NotFoundPage";

function Reimport({
  memberId,
  program,
  githubUrl,
}: {
  memberId: string;
  program: Program;
  githubUrl: string;
}) {
  const queryClient = useQueryClient();
  const isApplying = useIsMutating({ mutationKey: applyImportKey(program.id) }) > 0;
  const importer = useImportJob({
    memberId,
    programId: program.id,
    param: "job",
    paused: isApplying,
  });
  const { job } = importer;

  function start() {
    importer.start(githubUrl, (error) => {
      // 다른 곳에서 주소를 바꿨다. 다시 누를 때는 저장된 주소로 보낸다.
      if (error instanceof ApiError && error.fields.github_url) {
        void queryClient.invalidateQueries({ queryKey: programQuery(program.id).queryKey });
      }
    });
  }

  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col gap-2">
        <PageHeader
          eyebrow="GITHUB IMPORT"
          description={
            <>
              <p className="text-ink">
                <bdi>{program.name}</bdi>
              </p>
              <p>{githubUrl}</p>
            </>
          }
        >
          <PageHeading screenName="다시 정리">다시 정리</PageHeading>
        </PageHeader>
        <div>
          <Link to={`/programs/${program.id}`} className={textLinkClass}>
            프로그램으로 돌아가기
          </Link>
        </div>
      </div>
      <ReimportPanel program={program} importer={importer} onStart={start} />
      {job?.draft && (
        <Comparison
          key={job.id}
          memberId={memberId}
          programId={program.id}
          job={job as FinishedJob}
          locked={importer.locked}
        />
      )}
    </div>
  );
}

function ReimportProgram({ me, id }: { me: Me; id: string }) {
  // 남은 자동 정리 횟수는 한국 시간 0시에 늘어난다.
  useRecheckMember();
  const expectHeading = useExpectHeading();
  const { data: program, error, refetch } = useQuery(programQuery(id));

  if (isNotFound(error)) return <NotFoundPage focusOnMount={program !== undefined} />;
  if (program) {
    if (!program.can_edit) return <ForbiddenPage />;
    if (program.github_url === null) {
      return (
        <MessageScreen
          title="다시 정리"
          description={<p>등록된 GitHub 주소가 없어 다시 정리할 수 없습니다.</p>}
          actions={
            <Link to={`/programs/${program.id}/edit`} className={buttonClass("primary")}>
              수정 화면으로
            </Link>
          }
        />
      );
    }
    return <Reimport memberId={me.id} program={program} githubUrl={program.github_url} />;
  }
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

export function ReimportPage() {
  const { id = "" } = useParams();
  const session = useSession();
  // RequireMember 아래에서만 연다.
  if (session.status !== "member") return null;
  return <ReimportProgram key={id} me={session.me} id={id} />;
}
