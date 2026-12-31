import { useQuery } from "@tanstack/react-query";
import { type Ref, useId, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { Link, useLocation } from "react-router";

import { textLinkClass } from "../../components/button-class";
import { Panel } from "../../components/Panel";
import { RegionError } from "../../components/RegionError";
import { NoticeRegion } from "../../components/StatusNotice";
import { useListNotice } from "../../components/use-list-notice";
import { useSlow } from "../../components/use-slow";
import type { FormHandle } from "../admin/SaveNotice";
import { loginPath } from "../auth/next-path";
import { type Me, useSession } from "../auth/session";
import type { Program } from "../programs/program";
import { DeleteFeedbackDialog } from "./DeleteFeedbackDialog";
import {
  deletionNotices,
  type Feedback,
  type FeedbackDeletion,
  feedbackPath,
  programFeedbackCountQuery,
  sentToProgramQuery,
} from "./feedback";
import { FeedbackEntry, findEntryButton } from "./FeedbackEntry";
import { FeedbackForm } from "./FeedbackForm";

const TITLE = "의견과 개선 요청";

function Loading({ waiting }: { waiting: boolean }) {
  const slow = useSlow(waiting);
  return (
    <p role="status" className="text-muted empty:hidden">
      {slow && "불러오는 중…"}
    </p>
  );
}

interface SectionProps {
  programId: string;
  /** 누른 `다시 시도`가 사라지기 전에 초점을 옮긴다. */
  onRetry: () => void;
}

/** 받은 의견의 수. 읽고 답하는 곳은 의견함 하나다. */
function ReceivedCount({ programId, isOwner, onRetry }: SectionProps & { isOwner: boolean }) {
  const box = isOwner ? "received" : "all";
  const { data: count, isPending, error, errorUpdateCount, refetch } = useQuery(
    programFeedbackCountQuery(box, programId),
  );
  if (count === undefined && error) {
    return (
      <RegionError
        key={errorUpdateCount}
        error={error}
        onRetry={() => {
          onRetry();
          void refetch();
        }}
      />
    );
  }
  if (count === undefined) return <Loading waiting={isPending} />;
  if (count === 0) return <p className="text-muted">아직 받은 의견이 없습니다.</p>;
  return (
    <p className="flex flex-wrap items-center gap-x-4">
      받은 의견 {count.toLocaleString("ko-KR")}건
      <Link to={feedbackPath({ box, program_id: programId })} className={textLinkClass}>
        의견함에서 보기
      </Link>
    </p>
  );
}

/** 내가 남긴 의견 가운데 최근 것. 하나도 없으면 제목도 그리지 않는다. */
function SentFeedback({
  programId,
  memberId,
  onDeleted,
  onDeleteStart,
  onRetry,
}: SectionProps & {
  memberId: string;
  onDeleteStart: () => void;
  onDeleted: (outcome: FeedbackDeletion) => void;
}) {
  const { data, isPending, error, errorUpdateCount, refetch } = useQuery(
    sentToProgramQuery(programId),
  );
  const [deleting, setDeleting] = useState<Feedback>();
  const listRef = useRef<HTMLUListElement>(null);
  const headingId = useId();

  if (!data && error) {
    return (
      <RegionError
        key={errorUpdateCount}
        error={error}
        onRetry={() => {
          onRetry();
          void refetch();
        }}
      />
    );
  }
  if (!data) return <Loading waiting={isPending} />;
  return (
    <>
      {data.items.length > 0 && (
        <section aria-labelledby={headingId} className="flex flex-col gap-3">
          <h3 id={headingId} className="text-label">
            내가 남긴 의견
          </h3>
          <ul ref={listRef} className="flex flex-col gap-3">
            {data.items.map((feedback) => (
              <FeedbackEntry
                key={feedback.id}
                feedback={feedback}
                inProgram
                onDelete={() => {
                  onDeleteStart();
                  setDeleting(feedback);
                }}
              />
            ))}
          </ul>
          {data.total > data.items.length && (
            <div>
              <Link
                to={feedbackPath({ box: "sent", program_id: programId })}
                className={textLinkClass}
              >
                모두 보기
              </Link>
            </div>
          )}
        </section>
      )}
      {deleting && (
        <DeleteFeedbackDialog
          key={deleting.id}
          memberId={memberId}
          feedback={deleting}
          onDone={(outcome) => {
            // 대화 상자가 닫혀야 뒤쪽이 초점을 받을 수 있다.
            flushSync(() => setDeleting(undefined));
            onDeleted(outcome);
          }}
          onCancel={() => {
            flushSync(() => setDeleting(undefined));
            findEntryButton(listRef.current, deleting.id, "delete")?.focus();
          }}
        />
      )}
    </>
  );
}

interface ProgramFeedbackProps {
  program: Program;
  /** 쓰던 의견이 있는지 상세가 확인할 때 쓴다. */
  formRef: Ref<FormHandle>;
  /** 의견을 쓰기 시작하고 마칠 때 */
  onWritingChange: (writing: boolean) => void;
}

function MemberFeedback({
  me,
  program,
  formRef,
  onWritingChange,
}: ProgramFeedbackProps & { me: Me }) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const { notice, ref, ...notices } = useListNotice(program.id);
  const focusHeading = () => headingRef.current?.focus();

  function tell(message: Parameters<typeof notices.show>[0]) {
    flushSync(() => notices.show(message));
    notices.focus();
  }

  return (
    <Panel title={TITLE} headingRef={headingRef}>
      {(program.is_owner || me.role === "admin") && (
        <ReceivedCount
          programId={program.id}
          isOwner={program.is_owner}
          onRetry={focusHeading}
        />
      )}
      {!program.is_owner && (
        <>
          <div className={`flex flex-col ${notice ? "gap-4" : ""}`}>
            <NoticeRegion notice={notice} ref={ref} />
            <FeedbackForm
              ref={formRef}
              memberId={me.id}
              programId={program.id}
              onOpenChange={(open) => {
                if (open) notices.clear();
                onWritingChange(open);
              }}
              onSent={() =>
                tell({
                  message:
                    "의견을 보냈습니다. 답변은 의견함의 '보낸 의견'에서 볼 수 있습니다.",
                })
              }
            />
          </div>
          <SentFeedback
            memberId={me.id}
            programId={program.id}
            onDeleteStart={notices.clear}
            onDeleted={(outcome) => tell(deletionNotices[outcome])}
            onRetry={focusHeading}
          />
        </>
      )}
    </Panel>
  );
}

/** 상세의 의견 패널 (5단계 UX 스펙 5장). 다른 사람의 의견이 있는지는 말하지 않는다. */
export function ProgramFeedback(props: ProgramFeedbackProps) {
  const session = useSession();
  const location = useLocation();
  if (session.status === "visitor") {
    return (
      <Panel title={TITLE}>
        <div>
          <p>로그인하면 의견이나 개선 요청을 남길 수 있습니다.</p>
          <Link to={loginPath(location)} className={textLinkClass}>
            로그인
          </Link>
        </div>
      </Panel>
    );
  }
  if (session.status !== "member") return null;
  // 다른 탭에서 사람이 바뀌면 이전 사람이 입력하던 내용도 버린다.
  return <MemberFeedback key={session.me.id} me={session.me} {...props} />;
}
