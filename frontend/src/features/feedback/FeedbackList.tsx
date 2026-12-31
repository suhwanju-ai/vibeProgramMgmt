import { useQuery, useQueryClient } from "@tanstack/react-query";
import { type MouseEvent, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useBlocker, useNavigate, useSearchParams } from "react-router";

import { buttonClass } from "../../components/button-class";
import { isPlainClick, Pagination } from "../../components/Pagination";
import { RegionError } from "../../components/RegionError";
import { SelectField } from "../../components/SelectField";
import { NoticeRegion } from "../../components/StatusNotice";
import { useLastPage } from "../../components/use-last-page";
import { useListNotice } from "../../components/use-list-notice";
import { useRemovedFocus } from "../../components/use-removed-focus";
import { useSlow } from "../../components/use-slow";
import type { FormHandle } from "../admin/SaveNotice";
import { isSignedIn, type Me } from "../auth/session";
import { DeleteFeedbackDialog } from "./DeleteFeedbackDialog";
import {
  deletionNotices,
  type Feedback,
  type FeedbackBox,
  type FeedbackChanges,
  type FeedbackConditions,
  type FeedbackDeletion,
  type FeedbackKind,
  feedbackKinds,
  feedbackListQuery,
  feedbackPath,
  type FeedbackStatus,
  feedbackStatuses,
  feedbackStatusNames,
  kindNames,
  parseFeedbackConditions,
  toFeedbackSearch,
} from "./feedback";
import { FeedbackEntry, findEntryButton } from "./FeedbackEntry";
import { type ReplyDraft, ReplyForm } from "./ReplyForm";
import { LeaveDialog, useRestoredInput } from "./unsent-input";

const boxNames: Record<FeedbackBox, string> = {
  received: "받은 의견",
  sent: "보낸 의견",
  all: "전체",
};
const emptyMessages: Record<FeedbackBox, string> = {
  received: "아직 받은 의견이 없습니다.",
  sent: "아직 보낸 의견이 없습니다.",
  all: "아직 등록된 의견이 없습니다.",
};

/** 답변 양식을 연 의견. 조건이나 쪽이 바뀌면 닫힌다. */
interface Editing {
  search: string;
  id: string;
  draft?: FeedbackChanges;
}

/** 의견함의 구분, 조건, 의견, 쪽 이동 (5단계 UX 스펙 6장) */
export function FeedbackList({ me }: { me: Me }) {
  const queryClient = useQueryClient();
  const [searchParams] = useSearchParams();
  const navigate = useNavigate();
  const isAdmin = me.role === "admin";
  const conditions = useMemo(
    () => parseFeedbackConditions(searchParams, isAdmin),
    [searchParams, isAdmin],
  );
  const { box, status, kind, program_id } = conditions;
  const search = toFeedbackSearch(conditions);
  const resultRef = useRef<HTMLParagraphElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const formRef = useRef<FormHandle>(null);
  const [deleting, setDeleting] = useState<Feedback>();
  /** 저장하지 않은 답변이 있어 묻는 중. 나가면 이어서 할 일이다. */
  const [asking, setAsking] = useState<{ proceed: () => void }>();

  const restored = useRestoredInput<ReplyDraft>(me.id);
  const [editing, setEditing] = useState<Editing | undefined>(
    restored && { search, id: restored.id, draft: restored.changes },
  );
  if (editing && editing.search !== search) setEditing(undefined);

  const query = useQuery({
    ...feedbackListQuery(conditions),
    // 받은 의견과 보낸 의견은 뜻이 달라 이전 목록을 남겨 두지 않는다.
    placeholderData: (previous, previousQuery) =>
      previousQuery?.queryKey.at(-2) === box ? previous : undefined,
    // 쓰던 답변이 의견과 함께 사라지지 않게 한다.
    refetchOnWindowFocus: !editing,
    refetchOnReconnect: !editing,
  });
  const { data, isPending, isError, isPlaceholderData } = query;
  const slow = useSlow(isPending || isPlaceholderData || (isError && query.isFetching));
  // 돌아온 목록에 그 의견이 없으면 남겨 둔 입력도 버린다.
  if (
    editing &&
    data &&
    !isPlaceholderData &&
    !data.items.some(({ id, can_respond }) => id === editing.id && can_respond)
  ) {
    setEditing(undefined);
  }

  const notice = useListNotice(toFeedbackSearch({ ...conditions, page: 1 }));
  const { leaving, markRemoved } = useLastPage(data, isPlaceholderData, (page) => {
    void navigate(feedbackPath({ ...conditions, page }), {
      replace: true,
      preventScrollReset: true,
    });
  });
  const focusResult = () => resultRef.current?.focus({ preventScroll: true });
  const focusProps = useRemovedFocus(data?.items, focusResult);

  // 메뉴와 뒤로 가기. 이 화면 안의 동작은 `leaveForm`이 먼저 묻는다. 로그인이 끝나 옮길 때는 묻지 않는다.
  const blocker = useBlocker(
    ({ currentLocation, nextLocation }) =>
      (currentLocation.pathname !== nextLocation.pathname ||
        currentLocation.search !== nextLocation.search) &&
      isSignedIn(queryClient) &&
      (formRef.current?.isDirty() ?? false),
  );

  // 저장하는 중에 떠나려다 멈춘 이동. 저장되어 양식이 닫혔으면 물을 것이 없으므로 이 화면에 남는다.
  const leavingPage = editing !== undefined && blocker.state === "blocked";
  useEffect(() => {
    if (!editing && blocker.state === "blocked") blocker.reset();
  }, [editing, blocker]);

  function closeForm() {
    flushSync(() => {
      setAsking(undefined);
      setEditing(undefined);
    });
  }
  /** 답변 양식을 닫고 이어서 한다. 저장하지 않은 내용이 있으면 먼저 묻는다. */
  function leaveForm(proceed: () => void) {
    if (formRef.current?.isDirty()) {
      setAsking({ proceed });
      return;
    }
    closeForm();
    proceed();
  }

  function change(patch: Partial<FeedbackConditions>, moveToResult = false) {
    leaveForm(() => {
      notice.clear();
      void navigate(feedbackPath({ ...conditions, page: 1, ...patch }), {
        preventScrollReset: true,
      });
      if (!moveToResult) return;
      focusResult();
      resultRef.current?.scrollIntoView({ block: "start" });
    });
  }
  /** 링크를 그냥 누르면 직접 옮긴다. 새 탭으로 여는 동작은 브라우저에 맡긴다. */
  function follow(event: MouseEvent, patch: Partial<FeedbackConditions>, moveToResult = true) {
    if (!isPlainClick(event)) return;
    event.preventDefault();
    change(patch, moveToResult);
  }

  function openForm(id: string) {
    leaveForm(() => {
      notice.clear();
      setEditing({ search, id });
    });
  }
  /** 양식이나 대화 상자를 닫고 그 의견의 버튼으로 돌아간다. */
  function focusEntry(id: string, action: "respond" | "delete") {
    (findEntryButton(listRef.current, id, action) ?? resultRef.current)?.focus();
  }

  function finish(message: Parameters<typeof notice.show>[0], changed?: Feedback) {
    flushSync(() => {
      setEditing(undefined);
      setDeleting(undefined);
      setAsking(undefined);
      notice.show(message);
    });
    markRemoved();
    // 조건에서 빠질 의견이면 알림으로 간다. 저절로 다음 의견의 버튼으로 가지 않는다.
    if (changed && (!status || status === changed.status)) focusEntry(changed.id, "respond");
    else notice.focus();
  }

  const hasConditions = Boolean(status || kind || program_id);

  function describeResult(): string {
    if (slow) return "불러오는 중…";
    if (!data || leaving) return "";
    if (data.items.length > 0) return `의견 ${data.total.toLocaleString("ko-KR")}건`;
    if (data.total > 0) return "이 쪽에는 의견이 없습니다.";
    return hasConditions ? "조건에 맞는 의견이 없습니다." : emptyMessages[box];
  }

  function emptyAction(total: number) {
    if (total > 0) {
      return (
        <Link
          to={feedbackPath({ ...conditions, page: 1 })}
          className={buttonClass("secondary")}
          onClick={(event) => follow(event, { page: 1 })}
        >
          첫 쪽으로
        </Link>
      );
    }
    if (hasConditions) {
      return (
        <button
          type="button"
          className={buttonClass("secondary")}
          onClick={() => change({ status: "", kind: "", program_id: "" }, true)}
        >
          조건 모두 지우기
        </button>
      );
    }
    if (box !== "sent") return null;
    return (
      <div className="flex flex-col items-start gap-4">
        <p className="text-muted">의견은 프로그램 상세 화면에서 남길 수 있습니다.</p>
        <Link to="/" className={buttonClass("primary")}>
          프로그램 둘러보기
        </Link>
      </div>
    );
  }

  const programName =
    data?.items.find(({ program }) => program.id === program_id)?.program.name ??
    "선택한 프로그램";
  const boxes: FeedbackBox[] = isAdmin ? ["received", "sent", "all"] : ["received", "sent"];

  return (
    <div className="flex max-w-settings flex-col gap-4">
      <nav aria-label="의견 구분" className="border-b border-line">
        <ul className="flex gap-1">
          {boxes.map((value) => {
            // 프로그램 조건은 한 구분의 링크로만 생긴다.
            const patch = { box: value, program_id: "" };
            return (
              <li key={value}>
                <Link
                  to={feedbackPath({ ...conditions, page: 1, ...patch })}
                  aria-current={value === box ? "page" : undefined}
                  className="-mb-px flex min-h-11 min-w-11 items-center justify-center border-b-2 border-transparent px-2.5 text-label font-normal text-muted transition-colors hover:text-primary aria-[current=page]:border-primary aria-[current=page]:font-bold aria-[current=page]:text-primary md:px-3"
                  onClick={(event) => follow(event, patch, false)}
                >
                  {boxNames[value]}
                </Link>
              </li>
            );
          })}
        </ul>
      </nav>
      <div className="flex flex-col gap-2 md:flex-row md:flex-wrap md:items-start">
        <div className="md:w-40">
          <SelectField
            label="상태"
            hideLabel="md"
            value={status}
            onChange={(event) => change({ status: event.target.value as FeedbackStatus | "" })}
          >
            <option value="">모든 상태</option>
            {feedbackStatuses.map((value) => (
              <option key={value} value={value}>
                {feedbackStatusNames[value]}
              </option>
            ))}
          </SelectField>
        </div>
        <div className="md:w-40">
          <SelectField
            label="종류"
            hideLabel="md"
            value={kind}
            onChange={(event) => change({ kind: event.target.value as FeedbackKind | "" })}
          >
            <option value="">모든 종류</option>
            {feedbackKinds.map((value) => (
              <option key={value} value={value}>
                {kindNames[value]}
              </option>
            ))}
          </SelectField>
        </div>
        {program_id && (
          <p className="flex min-h-11 min-w-0 items-center gap-1 md:ml-auto">
            <span className="min-w-0">
              프로그램: <bdi>{programName}</bdi>
            </span>
            <button
              type="button"
              aria-label="프로그램 조건 지우기"
              className="size-11 shrink-0 cursor-pointer rounded-control transition-colors hover:bg-surface"
              onClick={() => change({ program_id: "" }, true)}
            >
              <span aria-hidden="true">×</span>
            </button>
          </p>
        )}
      </div>
      {box === "received" && (
        <p className="text-caption text-muted">
          메뉴의 숫자는 아직 '접수' 상태인 받은 의견의 수입니다.
        </p>
      )}
      <div className="flex flex-col gap-2">
        <NoticeRegion notice={notice.notice} ref={notice.ref} />
        <p
          ref={resultRef}
          role="status"
          tabIndex={-1}
          className="min-h-6 scroll-mt-4 text-label"
        >
          {describeResult()}
        </p>
      </div>
      {isPending && (
        <div aria-hidden="true" className="flex flex-col gap-3.5">
          {Array.from({ length: 4 }, (_, index) => (
            <div key={index} className="h-52 rounded-panel border border-line bg-surface" />
          ))}
        </div>
      )}
      {!data && isError && (
        <RegionError
          key={query.errorUpdateCount}
          error={query.error}
          onRetry={() => {
            focusResult();
            void query.refetch();
          }}
        />
      )}
      {data && !leaving && (
        <div aria-busy={isPlaceholderData} className="flex flex-col gap-6">
          {data.items.length > 0 ? (
            <ul ref={listRef} aria-label="의견" className="flex flex-col gap-3.5" {...focusProps}>
              {data.items.map((feedback) => (
                <FeedbackEntry
                  key={feedback.id}
                  feedback={feedback}
                  form={
                    editing?.id === feedback.id && feedback.can_respond ? (
                      <ReplyForm
                        ref={formRef}
                        memberId={me.id}
                        feedback={feedback}
                        draft={editing.draft}
                        onSaved={(changed) => finish({ message: "저장했습니다." }, changed)}
                        onGone={() => finish(deletionNotices.gone)}
                        onClose={() => {
                          closeForm();
                          focusEntry(feedback.id, "respond");
                        }}
                        onCancel={() =>
                          leaveForm(() => focusEntry(feedback.id, "respond"))
                        }
                      />
                    ) : undefined
                  }
                  onRespond={() => openForm(feedback.id)}
                  onDelete={() =>
                    leaveForm(() => {
                      notice.clear();
                      setDeleting(feedback);
                    })
                  }
                />
              ))}
            </ul>
          ) : (
            <div>{emptyAction(data.total)}</div>
          )}
          {data.items.length > 0 && data.total > data.size && (
            <Pagination
              page={data.page}
              pageCount={Math.ceil(data.total / data.size)}
              pathOf={(page) => feedbackPath({ ...conditions, page })}
              onLinkClick={(event, page) => follow(event, { page })}
            />
          )}
        </div>
      )}
      {deleting && (
        <DeleteFeedbackDialog
          key={deleting.id}
          memberId={me.id}
          feedback={deleting}
          onDone={(outcome: FeedbackDeletion) => finish(deletionNotices[outcome])}
          onCancel={() => {
            // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
            flushSync(() => setDeleting(undefined));
            focusEntry(deleting.id, "delete");
          }}
        />
      )}
      {(asking || leavingPage) && (
        <LeaveDialog
          title="저장하지 않고 나갈까요?"
          onLeave={() => {
            if (blocker.state === "blocked") {
              blocker.proceed();
              return;
            }
            closeForm();
            asking?.proceed();
          }}
          onStay={() => {
            setAsking(undefined);
            if (blocker.state === "blocked") blocker.reset();
          }}
        />
      )}
    </div>
  );
}
