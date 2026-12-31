import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { useLocation } from "react-router";

import { ConfirmDialog } from "../../components/ConfirmDialog";
import { dropFormDraft, getFormDraft, keepFormDraft } from "../auth/form-draft";
import { isSessionLost } from "../auth/session";

/** 로그인이 끝나기 전에 이 화면에서 입력하던 내용. 한 번만 쓴다. */
export function useRestoredInput<T>(memberId: string): T | undefined {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const [draft] = useState(() => getFormDraft<T>(queryClient, memberId, pathname));
  useEffect(() => {
    if (draft) dropFormDraft(queryClient);
  }, [draft, queryClient]);
  return draft;
}

/** 로그인이 끝나 양식이 사라질 때 입력을 남긴다. 남길 것이 없으면 `readInput`이 `undefined`를 준다. */
export function useKeepInput(memberId: string, readInput: () => unknown) {
  const queryClient = useQueryClient();
  const { pathname } = useLocation();
  const [path] = useState(pathname);
  const keep = useRef(() => {});
  useLayoutEffect(() => {
    keep.current = () => {
      if (!isSessionLost(queryClient)) return;
      const content = readInput();
      if (content !== undefined) keepFormDraft(queryClient, { memberId, path, content });
    };
  });
  useLayoutEffect(() => () => keep.current(), []);
}

/** 창을 닫거나 새로고침하기 전에 브라우저가 묻게 한다. */
export function useUnloadWarning(hasInput: () => boolean) {
  useEffect(() => {
    function handleBeforeUnload(event: BeforeUnloadEvent) {
      if (hasInput()) event.preventDefault();
    }
    window.addEventListener("beforeunload", handleBeforeUnload);
    return () => window.removeEventListener("beforeunload", handleBeforeUnload);
  });
}

interface LeaveDialogProps {
  title: string;
  onLeave: () => void;
  onStay: () => void;
}

export function LeaveDialog({ title, onLeave, onStay }: LeaveDialogProps) {
  return (
    <ConfirmDialog
      title={title}
      description="입력한 내용이 사라집니다."
      cancelLabel="계속 작성"
      confirmLabel="나가기"
      onConfirm={onLeave}
      onCancel={onStay}
    />
  );
}
