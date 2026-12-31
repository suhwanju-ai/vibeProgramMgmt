import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useRef } from "react";

import { isNotFound, isOutcomeUnknown } from "../../api/errors";
import { Choice } from "../../components/ChoiceGroup";
import { InlineAlert } from "../../components/InlineAlert";
import {
  assertSameMember,
  confirmMember,
  MemberChangedError,
  recheckMember,
  updateGithubToken,
} from "../auth/session";
import { allowBackgroundCheck } from "./github-token";

interface BackgroundCheckChoiceProps {
  memberId: string;
  /** 저장된 값 */
  allowed: boolean;
  /** 새로 바꿀 때. 이전 알림을 지운다. */
  onChange: () => void;
  onSaved: (allowed: boolean) => void;
  /** 토큰이 이미 없어 이 체크 상자가 사라졌다. */
  onGone: () => void;
}

/** 저장소 확인에 토큰을 쓰는 것의 허용 (6단계 UX 스펙 4.4). 바꾸면 바로 저장한다. */
export function BackgroundCheckChoice({
  memberId,
  allowed,
  onChange,
  onSaved,
  onGone,
}: BackgroundCheckChoiceProps) {
  const queryClient = useQueryClient();
  /** 다시 그리기 전에 연달아 눌러도 한 번만 보낸다. */
  const sending = useRef(false);
  const { mutate, isPending, variables, error, submittedAt } = useMutation({
    mutationFn: async (allow: boolean) => {
      await assertSameMember(queryClient, memberId);
      return allowBackgroundCheck(allow);
    },
    onSuccess: (token) => updateGithubToken(queryClient, memberId, token),
    onError: async (reason) => {
      if (isNotFound(reason)) {
        await confirmMember(queryClient);
        onGone();
      } else if (isOutcomeUnknown(reason)) {
        // 응답만 잃고 저장은 됐을 수 있다.
        recheckMember(queryClient);
      }
    },
  });
  // 다시 확인해 보니 저장됐으면 오류가 아니다.
  const failed =
    error !== null && !(error instanceof MemberChangedError) && variables !== allowed;

  return (
    <div className="flex flex-col gap-2">
      <Choice
        type="checkbox"
        label="저장소 변경을 확인할 때도 이 토큰 쓰기"
        help="허용하면 바로 한 번, 그 뒤로는 내가 누르지 않아도 하루 한 번, 내 프로그램의 저장소가 바뀌었는지 확인하는 데 이 토큰을 씁니다. 소스 내용은 읽거나 저장하지 않습니다. 켜지 않으면 공개 저장소만 확인합니다."
        checked={isPending ? variables : allowed}
        // 초점을 잃지 않게 `disabled`를 쓰지 않는다.
        aria-disabled={isPending}
        onChange={(event) => {
          if (sending.current) return;
          sending.current = true;
          onChange();
          mutate(event.target.checked, {
            onSuccess: (token) => onSaved(token.allow_background_check),
            onSettled: () => {
              sending.current = false;
            },
          });
        }}
      />
      {failed && <InlineAlert key={submittedAt} error={error} />}
    </div>
  );
}
