import { type KeyboardEvent, useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { Link, useLocation } from "react-router";

import { buttonClass, textLinkClass } from "../../components/button-class";
import { TextAreaField } from "../../components/TextAreaField";
import { useAnnouncer } from "../../components/use-announcer";
import type { Me } from "../auth/session";
import { AnswerText } from "./answer-text";
import { describeFailure, describeLength, examplesFor, type Failure, type Turn } from "./help";
import { useHelp, type Waiting } from "./help-context";
import { useVisibleArea } from "./use-visible-area";

const SLOW_AFTER = 15_000;
/** 맨 아래에서 이만큼 안이면 새 내용을 따라간다. */
const NEAR_BOTTOM = 48;
const INTEGRATIONS = "/admin/integrations";

const disabledClass = "aria-disabled:cursor-default aria-disabled:opacity-70";
const headerButtonClass = `min-h-11 shrink-0 cursor-pointer rounded-control px-3 text-label text-primary transition-colors hover:bg-paper ${disabledClass}`;
const speakerClass = "text-caption font-semibold text-muted";

const unseenMessages = {
  answer: "AI 도움말의 답이 도착했습니다.",
  failure: "AI 도움말이 답하지 못했습니다.",
};

const isComposing = (event: globalThis.KeyboardEvent) =>
  // 사파리는 조합을 끝낸 키를 isComposing 없이 229로 보낸다.
  event.isComposing || event.keyCode === 229;

function Question({ text }: { text: string }) {
  return (
    <div className="flex flex-col gap-1">
      <h3 className={speakerClass}>내 질문</h3>
      <p className="rounded-panel bg-tile px-4 py-3 whitespace-pre-wrap">{text}</p>
    </div>
  );
}

function Answer({ turn: { answer, truncated } }: { turn: Turn }) {
  return (
    <div data-answer="" className="flex min-w-0 flex-col gap-1">
      <h3 className={speakerClass}>AI 답변</h3>
      <AnswerText>{answer}</AnswerText>
      {truncated && (
        <p className="mt-2 text-caption text-muted">
          답이 길어 중간에 끊겼습니다. 질문을 나눠 다시 물어보세요.
        </p>
      )}
    </div>
  );
}

/** 진행 정도는 알 수 없어 기다리는 중이라는 것만 알린다. */
function WaitingNotice({ startedAt }: { startedAt: number }) {
  const [slow, setSlow] = useState(() => Date.now() - startedAt >= SLOW_AFTER);
  useEffect(() => {
    const timer = setTimeout(
      () => setSlow(true),
      Math.max(0, startedAt + SLOW_AFTER - Date.now()),
    );
    return () => clearTimeout(timer);
  }, [startedAt]);
  return (
    <p className="text-muted">
      {slow ? "아직 답을 만들고 있습니다." : "답을 만드는 중…"} 최대 1분 걸릴 수 있습니다.
    </p>
  );
}

function FailureAlert({ failure, role }: { failure: Failure; role: Me["role"] }) {
  const { wide, close } = useHelp();
  const { pathname } = useLocation();
  const { message, requestId, tone, linksToIntegrations } = describeFailure(failure, role);
  return (
    <div
      role="alert"
      className={`rounded-control border px-4 py-3 ${
        tone === "warning"
          ? "border-warning bg-warning-bg text-warning"
          : "border-danger bg-danger-bg text-danger"
      }`}
    >
      <p>{message}</p>
      {linksToIntegrations && (
        <Link
          to={INTEGRATIONS}
          className={textLinkClass}
          onClick={() => {
            // 이미 그 화면이면 경로가 바뀌지 않아 패널이 덮은 채로 남는다.
            if (!wide && pathname === INTEGRATIONS) close();
          }}
        >
          연동과 한도
        </Link>
      )}
      {requestId && (
        <p className="text-caption">
          오류 번호 <span className="font-mono select-all">{requestId}</span>
        </p>
      )}
    </div>
  );
}

/**
 * 도움말 패널 (F26). 768px 미만은 화면을 덮는 모달, 이상은 뒤 화면을 막지 않는 오른쪽 패널이다.
 * 닫아도 그려 두어 스크롤 자리와 입력란의 되돌리기 기록이 남는다.
 */
export function HelpPanel({ role }: { role: Me["role"] }) {
  const help = useHelp();
  const { state, wide, buttonRef, questionRef, close } = help;
  const { open, turns, waiting, draft, problem, failure, cancelled, unseen } = state;
  const lastTurn = turns.at(-1);
  const titleId = useId();
  const dialogRef = useRef<HTMLDialogElement>(null);
  const titleRef = useRef<HTMLHeadingElement>(null);
  const logRef = useRef<HTMLDivElement>(null);
  const { announce, region } = useAnnouncer();
  useVisibleArea(dialogRef, open);

  /** 방금 닫거나 형태를 바꾸기 직전의 초점. 패널 밖이었으면 `null`이다. */
  const focusedBefore = useRef<HTMLElement | null>(undefined);
  const scrollTop = useRef(0);
  useLayoutEffect(() => {
    const before = focusedBefore.current;
    focusedBefore.current = undefined;
    if (!open) {
      if (before) buttonRef.current?.focus({ preventScroll: true });
      return;
    }
    const dialog = dialogRef.current!;
    const log = logRef.current!;
    const outside = document.activeElement;
    if (wide) dialog.show();
    else dialog.showModal();
    log.scrollTop = scrollTop.current;
    if (before) {
      before.focus({ preventScroll: true });
    } else if (before === null && wide) {
      // 본문을 쓰던 중에 형태만 바뀌었다.
      if (outside instanceof HTMLElement) outside.focus({ preventScroll: true });
    } else {
      // 휴대폰에서는 키보드가 바로 떠 안내와 예시를 가리지 않게 제목에 둔다.
      (wide ? questionRef : titleRef).current?.focus({ preventScroll: true });
    }
    return () => {
      const active = document.activeElement;
      const isInside = active instanceof HTMLElement && dialog.contains(active);
      // 모달에서는 빈 곳을 눌러 초점이 없어도 본문에 있었던 것이 아니다.
      focusedBefore.current = isInside ? active : wide ? null : titleRef.current;
      scrollTop.current = log.scrollTop;
      dialog.close();
    };
  }, [open, wide, buttonRef, questionRef]);

  /** 대화의 맨 아래를 보고 있는지. 위를 읽는 동안에는 새 답이 와도 움직이지 않는다. */
  const following = useRef(true);
  const shown = useRef<{ waiting?: Waiting; turn?: Turn }>({});
  const exampleFocused = useRef(false);
  useLayoutEffect(() => {
    if (!open) return;
    const log = logRef.current!;
    const before = shown.current;
    shown.current = { waiting, turn: lastTurn };
    if (waiting && waiting !== before.waiting) {
      following.current = true;
      log.scrollTop = log.scrollHeight;
    } else if (lastTurn && lastTurn !== before.turn) {
      if (following.current) {
        const answer = [...log.querySelectorAll("[data-answer]")].at(-1)!;
        log.scrollTop +=
          answer.getBoundingClientRect().top - log.getBoundingClientRect().top - 16;
      }
      // 누른 예시가 답과 함께 사라졌다. 초점을 잃지 않게 대화에 둔다.
      if (exampleFocused.current && document.activeElement === document.body) {
        log.focus({ preventScroll: true });
      }
      exampleFocused.current = false;
    }
  }, [open, waiting, lastTurn]);

  // 초점이 본문에 있어도 Esc로 닫는다. 확인 창, 펼친 메뉴, 고치던 양식이 먼저 받아 처리했으면 그것만 닫힌다.
  useEffect(() => {
    if (!open) return;
    function handleKeyDown(event: globalThis.KeyboardEvent) {
      if (event.key !== "Escape" || event.defaultPrevented || isComposing(event)) return;
      event.preventDefault();
      close();
    }
    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  });

  function send() {
    if (!waiting && !help.send()) questionRef.current?.focus();
  }

  function handleQuestionKeyDown(event: KeyboardEvent<HTMLTextAreaElement>) {
    if (event.key !== "Enter" || event.shiftKey || !wide || isComposing(event.nativeEvent)) return;
    event.preventDefault();
    // 누르고 있어 되풀이된 Enter로 실패한 질문을 다시 보내지 않는다.
    if (!event.repeat) send();
  }

  return (
    <>
      {/* 결과가 올 때 읽히도록 기다리기 시작할 때부터 자리를 둔다. */}
      {(waiting || unseen) && (
        <div role="status" className="sr-only">
          {unseen && <p>{unseenMessages[unseen]}</p>}
        </div>
      )}
      <dialog
        ref={dialogRef}
        aria-labelledby={titleId}
        className="help-panel fixed top-[var(--help-top,0px)] right-0 bottom-auto left-0 z-5 m-0 h-[var(--help-height,100dvh)] max-h-none w-full max-w-none flex-col overflow-hidden overscroll-contain border-line-strong bg-surface pt-[env(safe-area-inset-top)] pr-[env(safe-area-inset-right)] pl-[env(safe-area-inset-left)] text-ink open:flex md:left-auto md:w-105 md:border-l md:pl-0 md:shadow-dialog"
        onCancel={(event) => {
          // 휴대폰의 뒤로 가기
          event.preventDefault();
          close();
        }}
        onClose={() => {
          // 브라우저가 막을 수 없게 스스로 닫았으면 상태를 맞춘다.
          if (!dialogRef.current?.open) close();
        }}
      >
        <div className="flex min-h-14 shrink-0 items-center gap-1 border-b border-line pr-1 pl-4">
          <h2 id={titleId} ref={titleRef} tabIndex={-1} className="min-w-0 flex-1 text-heading">
            AI 도움말
          </h2>
          {turns.length > 0 && (
            <button
              type="button"
              aria-disabled={waiting !== undefined}
              className={headerButtonClass}
              onClick={() => {
                if (waiting) return;
                help.clear();
                announce("대화를 지웠습니다.");
                questionRef.current?.focus();
              }}
            >
              대화 지우기
            </button>
          )}
          <button
            type="button"
            className={headerButtonClass}
            onClick={(event) => {
              // 사파리는 누른 버튼에 초점을 주지 않는다. 닫은 뒤 초점이 위쪽 막대의 버튼으로 가게 한다.
              event.currentTarget.focus();
              close();
            }}
          >
            닫기
          </button>
        </div>

        <div
          ref={logRef}
          role="log"
          aria-label="대화"
          tabIndex={0}
          className="flex min-h-0 flex-1 flex-col gap-5 overflow-y-auto overscroll-contain p-4 -outline-offset-2"
          onScroll={({ currentTarget: log }) => {
            following.current =
              log.scrollHeight - log.scrollTop - log.clientHeight <= NEAR_BOTTOM;
          }}
        >
          <div className="flex flex-col gap-2 text-caption text-muted">
            <p>포털 사용법을 물어보세요. 바로 앞의 질문 3개까지 이어서 답합니다.</p>
            <p>
              질문은 관리자가 연결한 AI 서버로 보내지며 포털에 저장하지 않습니다. 새로고침하거나
              로그아웃하면 대화가 사라집니다.
            </p>
          </div>
          {turns.length === 0 && (
            <div className="flex flex-col gap-2">
              <h3 className="text-label">이렇게 물어보세요</h3>
              <ul
                className="flex flex-col gap-2"
                onFocus={() => {
                  exampleFocused.current = true;
                }}
                onBlur={() => {
                  exampleFocused.current = false;
                }}
              >
                {examplesFor(role).map((question) => (
                  <li key={question}>
                    <button
                      type="button"
                      aria-disabled={waiting !== undefined}
                      className={`min-h-11 w-full cursor-pointer rounded-control border border-line-strong bg-surface px-4 py-2 text-left text-label transition-colors hover:bg-paper ${disabledClass}`}
                      onClick={() => {
                        if (!waiting) help.sendExample(question);
                      }}
                    >
                      {question}
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          )}
          {turns.map((turn, index) => (
            <div key={index} className="flex min-w-0 flex-col gap-4">
              <Question text={turn.question} />
              <Answer turn={turn} />
            </div>
          ))}
          {waiting && <Question text={waiting.question.trim()} />}
          {/* 글이 바뀔 때 읽히도록 자리는 항상 둔다. */}
          <div role="status">
            {waiting && (
              <WaitingNotice key={waiting.startedAt} startedAt={waiting.startedAt} />
            )}
          </div>
        </div>

        {/* 키보드가 떠 자리가 모자라면 대화가 먼저 줄고, 그래도 모자라면 여기도 스크롤한다. */}
        <div className="flex min-h-0 flex-col gap-3 overflow-y-auto overscroll-contain border-t border-line px-4 pt-3 pb-[calc(0.75rem+env(safe-area-inset-bottom))]">
          {failure && <FailureAlert failure={failure} role={role} />}
          <div>
            <div role="status">
              {cancelled && (
                <p className="mb-3 text-caption text-muted">
                  취소했습니다. 서버가 앞 질문을 마칠 때까지 최대 1분 동안은 새 질문을 보내지 못할 수
                  있습니다.
                </p>
              )}
            </div>
            <TextAreaField
              ref={questionRef}
              label="질문"
              rows={2}
              maxRows={6}
              action={<span className="text-caption text-muted">{describeLength(draft)}</span>}
              help={
                <>
                  AI가 쓴 답이라 틀릴 수 있습니다. 비밀번호와 토큰은 적지 마세요.
                  {wide && <span className="block">Enter로 보내기, Shift+Enter로 줄바꿈</span>}
                </>
              }
              error={problem}
              autoComplete="off"
              value={draft}
              readOnly={waiting !== undefined}
              onChange={(event) => help.write(event.target.value)}
              onKeyDown={handleQuestionKeyDown}
            />
          </div>
          {/* 누른 버튼이 사라져 초점을 잃지 않게 `질문 보내기`와 `취소`가 한 버튼이다. */}
          <button
            type="button"
            className={`${buttonClass(waiting ? "secondary" : "primary")} shrink-0 md:self-start`}
            onKeyDown={(event) => {
              if (event.key === "Enter" && event.repeat) event.preventDefault();
            }}
            onClick={(event) => {
              // 두 번 누르기의 두 번째가 바뀐 버튼을 누르지 않게 한다.
              if (event.detail > 1) return;
              if (waiting) {
                help.cancel();
                questionRef.current?.focus();
              } else {
                send();
              }
            }}
          >
            {waiting ? "취소" : "질문 보내기"}
          </button>
        </div>
        {region}
      </dialog>
    </>
  );
}
