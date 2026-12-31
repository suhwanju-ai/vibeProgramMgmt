import { useInfiniteQuery, useMutation, useQueryClient } from "@tanstack/react-query";
import { type RefObject, useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link } from "react-router";

import { describeError, isNotFound, isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Panel } from "../../components/Panel";
import { RegionError } from "../../components/RegionError";
import { NoticeRegion } from "../../components/StatusNotice";
import { useListNotice } from "../../components/use-list-notice";
import { useSlow } from "../../components/use-slow";
import type { FormHandle } from "../admin/SaveNotice";
import { assertSameMember, isCurrentMember, recheckMember } from "../auth/session";
import { LeaveDialog, useRestoredInput } from "../feedback/unsent-input";
import { deleteFile, type Program, type ProgramFile, programQuery } from "../programs/program";
import { installerName } from "../programs/ProgramDownloads";
import { VersionEntry } from "./VersionEntry";
import { DRAFT_PART, type VersionDraft, VersionForm } from "./VersionForm";
import {
  changeVersion,
  newVersionPath,
  type ProgramVersion,
  refreshProgram,
  versionName,
  versionsQuery,
  type VersionValues,
} from "./versions";

export const LEAVE_VERSION_TITLE = "저장하지 않고 나갈까요?";

/** 고치는 중인 버전. 로그인이 끝나 되살렸으면 입력하던 값도 있다. */
interface Editing {
  version: ProgramVersion;
  values?: VersionValues;
}

/** 지울지 묻는 중인 파일 */
interface Asked {
  version: ProgramVersion;
  file: ProgramFile;
  button: HTMLButtonElement;
}

interface VersionHistoryProps {
  program: Program;
  /** 고칠 수 있는 회원의 ID */
  editorId: string | undefined;
  headingRef: RefObject<HTMLHeadingElement | null>;
  /** 고치던 내용이 있는지 상세가 확인할 때 쓴다. */
  formRef: RefObject<FormHandle | null>;
  onEditingChange: (editing: boolean) => void;
}

/** 버튼을 ID로 찾는다. 줄이 다시 그려져도 지금 있는 것을 준다. */
function useButtons() {
  const [buttons] = useState(() => new Map<string, HTMLButtonElement>());
  return {
    /** 버튼이 없으면 `false`다. */
    focus: (id: string) => {
      buttons.get(id)?.focus();
      return buttons.has(id);
    },
    refFor: (id: string) => (element: HTMLButtonElement | null) => {
      if (element) buttons.set(id, element);
      else buttons.delete(id);
    },
  };
}

/** 상세의 변경 이력 (6단계 UX 스펙 3.1, 3.2) */
export function VersionHistory({
  program,
  editorId,
  headingRef,
  formRef,
  onEditingChange,
}: VersionHistoryProps) {
  const queryClient = useQueryClient();
  const hasVersions = program.version_count > 0;

  const restored = useRestoredInput<VersionDraft>(editorId ?? "", DRAFT_PART);
  const [editing, setEditing] = useState<Editing | undefined>(
    restored && { version: restored.base, values: restored.values },
  );
  const isEditing = editing !== undefined;
  /** 저장하지 않은 내용이 있어 묻는 중. 나가면 이어서 할 일이다. */
  const [asking, setAsking] = useState<{ proceed: () => void }>();
  const [asked, setAsked] = useState<Asked>();
  const [expanded, setExpanded] = useState<ReadonlySet<string>>(new Set());
  const { notice, ref: noticeRef, ...notices } = useListNotice(
    program.id,
    restored && { message: "로그인하기 전에 입력하던 내용을 되살렸습니다.", tone: "info" },
  );
  const toggles = useButtons();
  const edits = useButtons();

  const query = useInfiniteQuery({
    ...versionsQuery(program.id),
    enabled: hasVersions,
    // 고치는 동안 목록이 바뀌어 쓰던 글을 잃지 않게 한다.
    refetchOnWindowFocus: !isEditing,
    refetchOnReconnect: !isEditing,
  });
  const { data: versions, error, hasNextPage, isFetchingNextPage, isFetchNextPageError } = query;
  const slow = useSlow(hasVersions && !versions && !error);

  useEffect(() => {
    onEditingChange(isEditing);
  }, [onEditingChange, isEditing]);
  // 고칠 수 없게 되어 패널이 사라질 때
  useEffect(() => () => onEditingChange(false), [onEditingChange]);

  // 지워졌거나 볼 수 없게 됐다. 상세가 404 화면으로 바뀐다.
  const isGone = isNotFound(error);
  useEffect(() => {
    if (isGone) void queryClient.invalidateQueries({ queryKey: programQuery(program.id).queryKey });
  }, [isGone, queryClient, program.id]);

  /** `더 보기`를 누를 때 보이던 수. 새로 나온 첫 버전으로 초점을 옮긴다. */
  const shownBefore = useRef<number>(undefined);
  useEffect(() => {
    const before = shownBefore.current;
    if (before === undefined || isFetchingNextPage || !versions) return;
    shownBefore.current = undefined;
    const first = versions[before];
    if (first) toggles.focus(first.id);
    else if (!hasNextPage && !isFetchNextPageError) headingRef.current?.focus();
  });
  function showMore() {
    if (isFetchingNextPage) return;
    void query.fetchNextPage();
    shownBefore.current = versions?.length;
  }

  /** 고치던 내용이 있으면 물은 뒤에 한다. */
  function guard(proceed: () => void) {
    if (formRef.current?.isDirty()) setAsking({ proceed });
    else proceed();
  }
  function edit(version: ProgramVersion) {
    guard(() => {
      notices.clear();
      setEditing({ version });
    });
  }
  function closeForm(version: ProgramVersion) {
    flushSync(() => {
      setEditing(undefined);
      setAsking(undefined);
      // 되살린 버전은 접혀 있었다.
      setExpanded((ids) => new Set([...ids, version.id]));
    });
    // 아직 받지 않은 쪽의 버전을 되살린 것이면 줄도 함께 사라졌다.
    if (!edits.focus(version.id)) headingRef.current?.focus();
  }

  const deletion = useMutation({
    mutationFn: async ({ version, file }: Asked): Promise<"deleted" | "gone"> => {
      await assertSameMember(queryClient, editorId!);
      try {
        await deleteFile(file.id);
        return "deleted";
      } catch (reason) {
        if (isNotFound(reason)) return "gone";
        // 응답만 잃고 삭제는 됐을 수 있다.
        if (isOutcomeUnknown(reason)) {
          const { data, isError } = await query.refetch();
          const latest = data?.find(({ id }) => id === version.id);
          if (!isError && latest && !latest.files.some(({ id }) => id === file.id)) return "gone";
        }
        throw reason;
      }
    },
    onSuccess: (_, { version, file }) => {
      if (!isCurrentMember(queryClient, editorId!)) return;
      // 다시 부르는 동안 지운 파일이 남지 않게 먼저 뺀다.
      changeVersion(queryClient, program.id, version.id, (item) => ({
        ...item,
        files: item.files.filter(({ id }) => id !== file.id),
      }));
      refreshProgram(queryClient, program.id);
      void queryClient.invalidateQueries({ queryKey: versionsQuery(program.id).queryKey });
      recheckMember(queryClient);
    },
  });
  function confirmDelete(target: Asked) {
    deletion.mutate(target, {
      onSuccess: (outcome) => {
        flushSync(() => {
          setAsked(undefined);
          notices.show(
            outcome === "deleted"
              ? { message: "파일을 삭제했습니다." }
              : { message: "이미 삭제된 파일입니다.", tone: "info" },
          );
        });
        toggles.focus(target.version.id);
      },
    });
  }

  // 아직 받지 않은 쪽의 버전을 되살렸으면 맨 뒤에 둔다. 최근 것부터 받으므로 순서가 맞다.
  const shown =
    editing && !versions?.some(({ id }) => id === editing.version.id)
      ? [...(versions ?? []), editing.version]
      : versions;
  const newVersionLink = editorId && (
    <div>
      <Link to={newVersionPath(program.id)} className={buttonClass("secondary")}>
        새 버전
      </Link>
    </div>
  );

  return (
    <Panel
      title="변경 이력"
      description="최근 5개 버전의 설치 파일을 보관합니다."
      headingRef={headingRef}
    >
      {!hasVersions && (
        <p className="text-muted">
          아직 기록한 버전이 없습니다.{" "}
          {program.type === "website"
            ? "버전마다 바뀐 점을 남길 수 있습니다."
            : "새 버전을 만들면 지금 설치 파일은 이전 버전으로 보관됩니다."}
        </p>
      )}
      {newVersionLink}
      <div className={`flex flex-col ${notice ? "gap-4" : ""}`}>
        <NoticeRegion notice={notice} ref={noticeRef} />
        {shown && shown.length > 0 && (
          <ol className="flex flex-col divide-y divide-line">
            {shown.map((version) => (
              <VersionEntry
                key={version.id}
                program={program}
                version={version}
                expanded={expanded.has(version.id)}
                onToggle={() => {
                  const next = new Set(expanded);
                  if (!next.delete(version.id)) next.add(version.id);
                  setExpanded(next);
                }}
                toggleRef={toggles.refFor(version.id)}
                onEdit={editorId ? () => edit(version) : undefined}
                editRef={edits.refFor(version.id)}
                onDelete={
                  editorId
                    ? (file, button) => {
                        deletion.reset();
                        notices.clear();
                        setAsked({ version, file, button });
                      }
                    : undefined
                }
                form={
                  editorId &&
                  editing?.version.id === version.id && (
                    <VersionForm
                      ref={formRef}
                      memberId={editorId}
                      programId={program.id}
                      version={editing.version}
                      draft={editing.values}
                      onSaved={() => {
                        closeForm(version);
                        notices.show({ message: "저장했습니다." });
                      }}
                      onClose={() => closeForm(version)}
                      onCancel={() => guard(() => closeForm(version))}
                    />
                  )
                }
              />
            ))}
          </ol>
        )}
      </div>
      {hasVersions && !versions && error && !isGone && (
        <RegionError
          key={query.errorUpdateCount}
          error={error}
          onRetry={() => {
            // 누른 버튼이 사라진다.
            headingRef.current?.focus();
            void query.refetch();
          }}
        />
      )}
      {hasVersions && !versions && (
        <p role="status" className="text-muted empty:hidden">
          {slow && "불러오는 중…"}
        </p>
      )}
      {versions && hasNextPage && (
        <div className="flex flex-col gap-3">
          {isFetchNextPageError && !isFetchingNextPage && <MoreError error={error} />}
          <div>
            <button
              type="button"
              aria-disabled={isFetchingNextPage}
              className={`${buttonClass("secondary")} aria-disabled:cursor-default aria-disabled:opacity-70`}
              onClick={showMore}
            >
              {isFetchingNextPage
                ? "불러오는 중…"
                : isFetchNextPageError
                  ? "다시 시도"
                  : "이전 버전 더 보기"}
            </button>
          </div>
        </div>
      )}
      {asking && (
        <LeaveDialog
          title={LEAVE_VERSION_TITLE}
          onLeave={() => {
            // 대화 상자가 닫혀야 뒤쪽 입력란과 버튼이 초점을 받을 수 있다.
            flushSync(() => setAsking(undefined));
            asking.proceed();
          }}
          onStay={() => setAsking(undefined)}
        />
      )}
      {asked && (
        <ConfirmDialog
          title={`${versionName(asked.version)}의 ${installerName(asked.file)} 파일을 삭제할까요?`}
          description="바로 지워지며 되돌릴 수 없습니다. 변경 내용은 남습니다."
          confirmLabel="파일 삭제"
          pendingLabel="삭제 중…"
          pending={deletion.isPending}
          failure={
            deletion.isError ? { key: deletion.submittedAt, error: deletion.error } : undefined
          }
          onConfirm={() => confirmDelete(asked)}
          onCancel={() => {
            flushSync(() => setAsked(undefined));
            // 그사이 지워진 파일이면 버튼도 사라졌다.
            if (asked.button.isConnected) asked.button.focus();
            else toggles.focus(asked.version.id);
          }}
        />
      )}
    </Panel>
  );
}

/** 이미 받은 목록은 두고 버튼 위에만 알린다. */
function MoreError({ error }: { error: unknown }) {
  const { message, requestId } = describeError(error);
  return (
    <div role="alert" className="text-danger">
      <p>오류: {message}</p>
      {requestId && (
        <p className="text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </p>
      )}
    </div>
  );
}
