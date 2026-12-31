import { useIsMutating, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { Link, useParams } from "react-router";

import { ApiError, isNotFound } from "../api/errors";
import { textLinkClass } from "../components/button-class";
import { ErrorScreen } from "../components/ErrorScreen";
import { useExpectHeading } from "../components/heading-focus";
import { LoadingScreen } from "../components/LoadingScreen";
import { PageHeader } from "../components/PageHeader";
import { PageHeading } from "../components/PageHeading";
import { type Me, useRecheckMember, useSession } from "../features/auth/session";
import {
  compareDraft,
  type FinishedJob,
  type ReadmeSource,
} from "../features/imports/compare";
import { applyImportKey, Comparison } from "../features/imports/Comparison";
import {
  coveredKeys,
  type ReadmeResult,
  toImportDraft,
} from "../features/imports/readme-draft";
import { ReadmeSection, type ReadmeTexts } from "../features/imports/ReadmePanel";
import { ReimportPanel } from "../features/imports/ReimportPanel";
import { useImportJob } from "../features/imports/use-import-job";
import { useReadmeDraft } from "../features/imports/use-readme-draft";
import { type Program, programQuery } from "../features/programs/program";
import { ForbiddenPage } from "./ForbiddenPage";
import { NotFoundPage } from "./NotFoundPage";

const readmeTexts: ReadmeTexts = {
  title: "README.md로 다시 정리",
  description:
    "README.md 파일을 관리자가 설정한 ModelDock 서버로 보내 지금 내용과 비교합니다. 비공개 프로그램도 파일의 내용을 보냅니다. 포털은 파일을 저장하지 않습니다. 고른 항목만 바뀝니다.",
  waiting:
    "몇 분 걸릴 수 있습니다. 정리하는 동안 이 화면에 머물러 주세요. 떠나면 결과를 볼 수 없습니다.",
  stopped: "결과를 쓰지 않습니다. 서버에서 앞선 정리가 끝난 뒤에 다시 시작할 수 있습니다.",
  unavailable: "지금은 README.md로 정리할 수 없습니다. 수정 화면에서 직접 고쳐 주세요.",
  done: "README.md를 읽었습니다. 아래에서 지금 내용과 비교해 주세요. 이 화면을 떠나면 결과가 사라집니다.",
  // 초점이 비교로 옮겨져 제목이 읽힌다.
  doneAnnouncement: "",
};

function Reimport({ memberId, program }: { memberId: string; program: Program }) {
  const { github_url: githubUrl } = program;
  const queryClient = useQueryClient();
  const isApplying = useIsMutating({ mutationKey: applyImportKey(program.id) }) > 0;
  /** README.md로 만든, 비교할 초안. 새로고침하면 사라진다. */
  const [readmeSource, setReadmeSource] = useState<ReadmeSource>();
  const readme = useReadmeDraft({ memberId, paused: isApplying, onResult: showReadme });
  const importer = useImportJob({
    memberId,
    programId: program.id,
    param: "job",
    enabled: githubUrl !== null,
    // 한 번에 하나씩만 정리한다. 서버가 취소한, 동의를 기다리던 작업은 끝난 뒤에 다시 읽힌다.
    paused: isApplying || readme.waiting,
  });
  /** 비교할 수 있는 GitHub 작업 */
  const job = githubUrl !== null && importer.job?.draft ? (importer.job as FinishedJob) : undefined;
  const source = job ?? readmeSource;

  /** README의 결과로 비교를 바꾼다. 제목만 읽은 결과가 앞의 온전한 비교를 밀어내지 않게 한다. */
  function showReadme(result: ReadmeResult) {
    const made: ReadmeSource = {
      id: `readme-${Date.now()}`,
      draft: toImportDraft(result),
      covered: coveredKeys(result),
    };
    if (result.status === "partial") {
      if (source || compareDraft(program, made, new Set()).rows.length === 0) return;
    }
    setReadmeSource(made);
    if (job) importer.release();
  }

  // 나중에 끝난 GitHub 정리가 README의 비교를 대신한다.
  const isReplaced = job !== undefined && readmeSource !== undefined;
  useEffect(() => {
    if (!isReplaced) return;
    setReadmeSource(undefined);
    readme.clear();
  });

  function startReadme(file: File) {
    if (importer.isBusy() || importer.unavailable) return;
    readme.start(file);
  }

  function start() {
    if (githubUrl === null) return;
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
          eyebrow={githubUrl === null ? "README IMPORT" : "GITHUB IMPORT"}
          description={
            <>
              <p className="text-ink">
                <bdi>{program.name}</bdi>
              </p>
              {githubUrl === null ? (
                <p>
                  등록된 GitHub 주소가 없어 README.md로만 정리할 수 있습니다. GitHub 주소는 수정
                  화면에서 넣을 수 있습니다.
                </p>
              ) : (
                <p>{githubUrl}</p>
              )}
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
      {githubUrl !== null && (
        <ReimportPanel
          program={program}
          importer={importer}
          blocked={
            readme.waiting
              ? "README.md를 정리하고 있습니다. 끝난 뒤에 시작할 수 있습니다."
              : undefined
          }
          onStart={start}
        />
      )}
      <div className="max-w-settings">
        <ReadmeSection
          importer={{ ...importer, readme: { ...readme, start: startReadme } }}
          texts={readmeTexts}
        >
          {githubUrl === null && importer.quota && !importer.unavailable && (
            <p>
              오늘 {importer.quota.limit}회 중 {importer.quota.remaining}회 남음
            </p>
          )}
        </ReadmeSection>
      </div>
      {source && (
        <Comparison
          key={source.id}
          memberId={memberId}
          programId={program.id}
          source={source}
          locked={importer.locked || readme.waiting}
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
    return <Reimport memberId={me.id} program={program} />;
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
