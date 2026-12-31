import { type ReactNode, useState } from "react";
import { Link } from "react-router";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { formatDateTime } from "../../datetime";
import {
  type Feedback,
  type FeedbackStatus,
  feedbackStatusNames,
  kindNames,
} from "./feedback";
import { shorten } from "./shorten";

const statusClasses: Record<FeedbackStatus, string> = {
  open: "bg-info-bg text-info",
  in_progress: "bg-warning-bg text-warning",
  done: "bg-success-bg text-success",
  declined: "bg-tile text-muted",
};
const badgeClass = "inline-block rounded-control px-3 py-1 text-caption";

interface PlainTextProps {
  /** `더 보기`의 낭독 이름 앞에 붙이는 말 */
  subject: string;
  text: string;
  expanded: boolean;
  onToggle: () => void;
}

/** 줄바꿈만 살린 일반 글. HTML, Markdown, 주소를 해석하지 않는다. 길면 앞부분만 넣는다. */
function PlainText({ subject, text, expanded, onToggle }: PlainTextProps) {
  const short = shorten(text);
  const label = expanded ? "접기" : "더 보기";
  return (
    <div>
      <p className="whitespace-pre-wrap">
        <bdi>{expanded ? text : (short ?? text)}</bdi>
      </p>
      {short !== undefined && (
        <button
          type="button"
          aria-expanded={expanded}
          aria-label={`${subject}, ${label}`}
          className={`cursor-pointer ${textLinkClass}`}
          onClick={onToggle}
        >
          {label}
        </button>
      )}
    </div>
  );
}

interface FeedbackEntryProps {
  feedback: Feedback;
  /** 프로그램 상세에서는 프로그램 이름과 답변 버튼을 뺀다. */
  inProgram?: boolean;
  /** 답변 양식. 있으면 버튼과 지금 답변 대신 보여 준다. */
  form?: ReactNode;
  onRespond?: () => void;
  onDelete: () => void;
}

/** 의견 한 건 (5단계 UX 스펙 6.2). 버튼은 `data-action`으로 찾는다. */
export function FeedbackEntry({
  feedback,
  inProgram = false,
  form,
  onRespond,
  onDelete,
}: FeedbackEntryProps) {
  const { program, kind, status, author, is_author, body, reply } = feedback;
  // 답변하는 동안 의견 전체를 볼 수 있게 펼친다.
  const [bodyExpanded, setBodyExpanded] = useState(form !== undefined);
  const [replyExpanded, setReplyExpanded] = useState(false);
  const subject = `${program.name}, ${is_author ? "내 의견" : `${author.name}의 의견`}`;
  const canRespond = feedback.can_respond && onRespond !== undefined;

  return (
    <li
      data-id={feedback.id}
      className="flex min-w-0 flex-col gap-3 rounded-panel border border-line bg-surface p-4 md:p-4.5"
    >
      <p className="flex flex-wrap gap-2">
        <span className={`${badgeClass} bg-tile text-muted`}>{kindNames[kind]}</span>
        <span className={`${badgeClass} ${statusClasses[status]}`}>
          {feedbackStatusNames[status]}
        </span>
      </p>
      <div>
        {!inProgram && (
          <h2 className="text-heading">
            <Link to={`/programs/${program.id}`} className="hover:text-primary hover:underline">
              <bdi>{program.name}</bdi>
            </Link>
          </h2>
        )}
        <p className="text-caption text-muted">
          {is_author ? "내가 씀" : <bdi>{author.name}</bdi>} · {formatDateTime(feedback.created_at)}
        </p>
      </div>
      <PlainText
        subject={subject}
        text={body}
        expanded={bodyExpanded}
        onToggle={() => setBodyExpanded(!bodyExpanded)}
      />
      {reply !== null && !form && (
        <div className="border-l-3 border-line-strong pl-3">
          <p className="text-label">답변</p>
          <PlainText
            subject={`${subject}의 답변`}
            text={reply}
            expanded={replyExpanded}
            onToggle={() => setReplyExpanded(!replyExpanded)}
          />
        </div>
      )}
      {feedback.updated_at !== feedback.created_at && (
        <p className="text-caption text-muted">
          마지막 처리 {formatDateTime(feedback.updated_at)}
        </p>
      )}
      {form}
      {!form && (canRespond || feedback.can_delete) && (
        // 잘못 누르지 않게 떨어뜨린다.
        <div className="flex flex-col gap-6 md:flex-row">
          {canRespond && (
            <button
              type="button"
              data-action="respond"
              aria-label={`${subject}, 답변과 상태`}
              className={buttonClass("secondary")}
              onClick={() => {
                setBodyExpanded(true);
                onRespond();
              }}
            >
              답변과 상태
            </button>
          )}
          {feedback.can_delete && (
            <button
              type="button"
              data-action="delete"
              aria-label={`${subject}, 삭제`}
              className={buttonClass("danger")}
              onClick={onDelete}
            >
              삭제
            </button>
          )}
        </div>
      )}
    </li>
  );
}

/** 목록에서 그 의견의 버튼을 찾는다. */
export function findEntryButton(
  list: HTMLElement | null,
  id: string,
  action: "respond" | "delete",
): HTMLElement | null | undefined {
  return [...(list?.querySelectorAll<HTMLElement>("[data-id]") ?? [])]
    .find(({ dataset }) => dataset.id === id)
    ?.querySelector<HTMLElement>(`[data-action=${action}]`);
}
