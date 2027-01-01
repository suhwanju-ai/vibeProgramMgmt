import { api } from "../../api/client";
import { ApiError, describeError } from "../../api/errors";
import { countCharacters } from "../auth/fields";
import type { Me } from "../auth/session";
import { cleanText } from "../feedback/feedback";
import { invisible } from "../programs/conditions";

/** 끝난 질문과 답 하나 */
export interface Turn {
  question: string;
  answer: string;
  /** 답이 중간에 끊겼다. */
  truncated: boolean;
}

/** F26 API 계약의 응답. ModelDock이 실패해도 200이다. */
type HelpResult =
  | { status: "answered"; answer: string; truncated: boolean; error_code: null; message: null }
  | { status: "failed"; answer: null; truncated: false; error_code: string; message: string };

const QUESTION_LIMIT = 1000;
const HISTORY_LIMIT = 3;

/** 최대 60초 기다린다. 취소해도 서버는 앞 질문을 계속 처리한다. */
export const askHelp = (question: string, turns: readonly Turn[], signal: AbortSignal) =>
  api.post<HelpResult>(
    "/api/help",
    {
      question: cleanText(question),
      history: turns.slice(-HISTORY_LIMIT).map(({ question, answer }) => ({ question, answer })),
    },
    signal,
  );

const isBlank = (text: string) =>
  [...text].every((character) => /\s/.test(character) || invisible.test(character));

/** 보낼 수 없는 까닭. 규칙과 문구는 서버와 같다. */
export function findQuestionProblem(text: string): string | undefined {
  const question = cleanText(text);
  if (isBlank(question)) return "질문을 입력해 주세요.";
  if (countCharacters(question) > QUESTION_LIMIT) {
    return `질문은 ${QUESTION_LIMIT.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`;
  }
  return undefined;
}

export const describeLength = (text: string) =>
  `${countCharacters(cleanText(text)).toLocaleString("ko-KR")} / ${QUESTION_LIMIT.toLocaleString("ko-KR")}자`;

const memberExamples = [
  "프로그램은 어떻게 등록하나요?",
  "이전 버전의 설치 파일은 어디에서 받나요?",
  "비공개와 회원 공개는 무엇이 다른가요?",
  "GitHub 토큰은 언제 필요한가요?",
];
const adminExamples = ["가입 신청은 어떻게 승인하나요?", "백업은 어떻게 하나요?"];

export const examplesFor = (role: Me["role"]) =>
  role === "admin" ? [...memberExamples, ...adminExamples] : memberExamples;

/** 답을 받지 못한 까닭. ModelDock의 실패이거나 요청의 오류다. */
export type Failure = { code: string; message: string } | { error: unknown };

interface FailureView {
  message: string;
  requestId?: string;
  tone: "warning" | "danger";
  /** 관리자가 고칠 수 있는 설정 화면을 함께 알린다. */
  linksToIntegrations?: boolean;
}

const serverProblems = [
  "MODELDOCK_AUTH",
  "MODELDOCK_NOT_FOUND",
  "MODELDOCK_REJECTED",
  "MODELDOCK_UNAVAILABLE",
];

/** 입력란 위에 보여 줄 까닭 (UX 스펙 3.2) */
export function describeFailure(failure: Failure, role: Me["role"]): FailureView {
  if ("error" in failure) {
    const { error } = failure;
    const isLimited = error instanceof ApiError && error.code === "RATE_LIMITED";
    return { ...describeError(error), tone: isLimited ? "warning" : "danger" };
  }
  const { code, message } = failure;
  const isAdmin = role === "admin";
  if (code === "MODELDOCK_NOT_CONFIGURED") {
    return isAdmin
      ? {
          message: "AI 도움말이 아직 설정되지 않았습니다. ModelDock을 연결해 주세요.",
          tone: "warning",
          linksToIntegrations: true,
        }
      : { message, tone: "warning" };
  }
  if (isAdmin && serverProblems.includes(code)) {
    return {
      message: "AI 도움말 서버를 쓸 수 없습니다. 연결 시험으로 확인해 주세요.",
      tone: "danger",
      linksToIntegrations: true,
    };
  }
  return { message, tone: "danger" };
}
