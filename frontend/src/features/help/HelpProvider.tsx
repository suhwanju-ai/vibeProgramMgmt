import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ReactNode, useEffect, useReducer, useRef } from "react";
import { useLocation } from "react-router";

import { ApiError } from "../../api/errors";
import { useWide } from "../../components/use-wide";
import { assertSameMember, isCurrentMember, MemberChangedError } from "../auth/session";
import { loadMarkdown } from "./answer-text";
import { askHelp, type Failure, findQuestionProblem, type Turn } from "./help";
import { HelpContext, type HelpState, type Waiting } from "./help-context";

type Action =
  | { type: "moved"; memberId: string | undefined; pathname: string; keepOpen: boolean }
  | { type: "opened" }
  | { type: "closed" }
  | { type: "written"; text: string }
  | { type: "rejected"; problem: string }
  | { type: "asked"; waiting: Waiting }
  | { type: "answered"; turn: Turn }
  | { type: "failed"; failure: Failure }
  | { type: "cancelled" }
  | { type: "cleared" };

const startState = (memberId: string | undefined, pathname: string): HelpState => ({
  memberId,
  pathname,
  open: false,
  turns: [],
  draft: "",
  cancelled: false,
});

/** 답을 받지 못한 질문을 대화에서 빼고 입력란으로 되돌린다. */
const takeBack = (state: HelpState): HelpState => ({
  ...state,
  waiting: undefined,
  draft: state.waiting?.typed ? state.waiting.question : state.draft,
});

function reduce(state: HelpState, action: Action): HelpState {
  switch (action.type) {
    case "moved": {
      const { memberId, pathname, keepOpen } = action;
      // 공용 PC에서 앞 회원의 대화가 다음 회원에게 보이지 않게 모두 버린다.
      if (memberId !== state.memberId) return startState(memberId, pathname);
      return { ...state, pathname, open: state.open && keepOpen };
    }
    case "opened":
      return { ...state, open: true, unseen: undefined };
    case "closed":
      return { ...state, open: false };
    case "written":
      return { ...state, draft: action.text, problem: undefined };
    case "rejected":
      return { ...state, problem: action.problem };
    case "asked":
      return {
        ...state,
        waiting: action.waiting,
        draft: action.waiting.typed ? "" : state.draft,
        problem: undefined,
        failure: undefined,
        cancelled: false,
      };
    case "answered":
      return {
        ...state,
        waiting: undefined,
        turns: [...state.turns, action.turn],
        unseen: state.open ? undefined : "answer",
      };
    case "failed": {
      const { failure } = action;
      const error = "error" in failure ? failure.error : undefined;
      const problem =
        state.waiting?.typed && error instanceof ApiError && error.code === "VALIDATION_ERROR"
          ? error.fields.question
          : undefined;
      return {
        ...takeBack(state),
        problem,
        failure: problem ? undefined : failure,
        unseen: state.open ? undefined : "failure",
      };
    }
    case "cancelled":
      return { ...takeBack(state), cancelled: true };
    case "cleared":
      return { ...state, turns: [], failure: undefined, cancelled: false };
  }
}

interface HelpProviderProps {
  /** 로그인한 회원. 바뀌면 대화를 지우고 기다리던 요청을 끊는다. */
  memberId: string | undefined;
  /** 이 화면에 버튼과 패널이 있는지. 없어도 대화는 남는다. */
  available: boolean;
  children: ReactNode;
}

/** 화면을 옮겨도 남는 도움말의 대화 (F26). 서버와 브라우저 저장소에는 남기지 않는다. */
export function HelpProvider({ memberId, available, children }: HelpProviderProps) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const wide = useWide();
  const [state, dispatch] = useReducer(reduce, startState(memberId, pathname));
  const buttonRef = useRef<HTMLButtonElement>(null);
  const questionRef = useRef<HTMLTextAreaElement>(null);
  /** 기다리는 요청. 다시 그리기 전에 연달아 눌러도 한 번만 보내고, 취소한 뒤에 온 답을 가린다. */
  const running = useRef<AbortController>(undefined);

  // 새 화면의 h1로 초점을 옮기기 전에 모달이 닫히도록 이동과 함께 그린다.
  if (
    memberId !== state.memberId ||
    pathname !== state.pathname ||
    (state.open && !available)
  ) {
    dispatch({ type: "moved", memberId, pathname, keepOpen: available && wide });
  }

  // 응답이 401이면 AppShell이 조회와 변경의 오류를 보고 로그인 화면으로 옮긴다.
  const { mutate, reset } = useMutation({
    mutationFn: async ({
      id,
      question,
      turns,
      signal,
    }: {
      id: string;
      question: string;
      turns: readonly Turn[];
      signal: AbortSignal;
    }) => {
      await assertSameMember(queryClient, id);
      signal.throwIfAborted();
      const [result] = await Promise.all([askHelp(question, turns, signal), loadMarkdown()]);
      return result;
    },
    // 끝난 질문과 답을 캐시에 남기지 않는다.
    gcTime: 0,
  });

  function stop() {
    running.current?.abort();
    running.current = undefined;
    reset();
  }

  useEffect(
    () => () => {
      running.current?.abort();
      running.current = undefined;
      reset();
    },
    [memberId, reset],
  );

  function ask(question: string, typed: boolean) {
    if (running.current || memberId === undefined) return;
    const controller = new AbortController();
    running.current = controller;
    dispatch({ type: "asked", waiting: { question, typed, startedAt: Date.now() } });

    /** 이 질문을 아직 기다리고 있으면 끝낸다. 그사이 취소했거나 회원이 바뀌었으면 `false`다. */
    const finish = () => {
      if (running.current !== controller || !isCurrentMember(queryClient, memberId)) return false;
      running.current = undefined;
      return true;
    };
    mutate(
      { id: memberId, question, turns: state.turns, signal: controller.signal },
      {
        onSuccess: (result) => {
          if (!finish()) return;
          if (result.status === "answered") {
            const { answer, truncated } = result;
            dispatch({ type: "answered", turn: { question: question.trim(), answer, truncated } });
          } else {
            const { error_code: code, message } = result;
            dispatch({ type: "failed", failure: { code, message } });
          }
        },
        onError: (error) => {
          // 로그인이 끝났거나 사람이 바뀌었다. 곧 대화를 모두 지운다.
          const isLost =
            error instanceof MemberChangedError ||
            (error instanceof ApiError && error.code === "UNAUTHENTICATED");
          if (!isLost && finish()) dispatch({ type: "failed", failure: { error } });
        },
      },
    );
  }

  return (
    <HelpContext
      value={{
        state,
        wide,
        buttonRef,
        questionRef,
        open: () => dispatch({ type: "opened" }),
        close: () => dispatch({ type: "closed" }),
        write: (text) => dispatch({ type: "written", text }),
        send: () => {
          const problem = findQuestionProblem(state.draft);
          if (problem) dispatch({ type: "rejected", problem });
          else ask(state.draft, true);
          return !problem;
        },
        sendExample: (question) => ask(question, false),
        cancel: () => {
          stop();
          dispatch({ type: "cancelled" });
        },
        clear: () => {
          reset();
          dispatch({ type: "cleared" });
        },
      }}
    >
      {children}
    </HelpContext>
  );
}
