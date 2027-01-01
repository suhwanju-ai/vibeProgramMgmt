import { createContext, type RefObject, useContext } from "react";

import type { Failure, Turn } from "./help";

/** 답을 기다리는 질문 */
export interface Waiting {
  /** 입력한 그대로. 실패하거나 취소하면 되돌린다. */
  question: string;
  /** 예시를 눌러 보낸 질문은 입력란에 되돌리지 않는다. */
  typed: boolean;
  startedAt: number;
}

/** 한 회원의 대화. 이 탭의 메모리에만 둔다. */
export interface HelpState {
  memberId: string | undefined;
  pathname: string;
  open: boolean;
  turns: readonly Turn[];
  waiting?: Waiting;
  draft: string;
  /** 입력란에 붙는 오류 */
  problem?: string;
  failure?: Failure;
  /** 방금 취소했다. */
  cancelled: boolean;
  /** 패널을 닫은 사이에 온 결과 */
  unseen?: "answer" | "failure";
}

interface Help {
  state: HelpState;
  wide: boolean;
  /** 위쪽 막대의 버튼. 닫으면 초점이 돌아간다. */
  buttonRef: RefObject<HTMLButtonElement | null>;
  questionRef: RefObject<HTMLTextAreaElement | null>;
  open: () => void;
  close: () => void;
  write: (text: string) => void;
  /** 입력란의 글을 보낸다. 보낼 수 없으면 까닭을 입력란에 붙이고 `false`를 준다. */
  send: () => boolean;
  sendExample: (question: string) => void;
  cancel: () => void;
  clear: () => void;
}

export const HelpContext = createContext<Help | undefined>(undefined);

export function useHelp(): Help {
  const help = useContext(HelpContext);
  if (!help) throw new Error("HelpProvider 안에서만 쓸 수 있습니다.");
  return help;
}
