import { useMutation, useQueryClient } from "@tanstack/react-query";
import type { ReactNode } from "react";

import { ConfirmDialog, type ConfirmFailure } from "../../components/ConfirmDialog";
import { isCurrentMember } from "../auth/session";
import { programsKey } from "../programs/program";
import {
  changeMemberStatus,
  type Member,
  membersKey,
  storeMember,
  UnconfirmedError,
} from "./members";

export type StatusAction = "approve" | "reject" | "suspend" | "restore";

interface ActionText {
  status: "active" | "suspended";
  title: (name: string) => string;
  body: (member: Member) => ReactNode;
  confirmLabel: string;
  pendingLabel: string;
  /** `member`는 `박지민님(jimin@example.com)`이다. */
  done: (member: string) => string;
}

const adminNote = ({ role }: Member) =>
  role === "admin" && <p>관리자 권한으로 로그인할 수 있게 됩니다.</p>;

const actions: Record<StatusAction, ActionText> = {
  approve: {
    status: "active",
    title: (name) => `${name}님의 가입을 승인할까요?`,
    body: (member) => (
      <>
        <p>
          로그인해서 회원 공개 프로그램을 보고 프로그램을 등록할 수 있게 됩니다. 승인 알림은
          가지 않으니 직접 알려 주세요.
        </p>
        {adminNote(member)}
      </>
    ),
    confirmLabel: "승인",
    pendingLabel: "승인 중…",
    done: (member) => `${member}의 가입을 승인했습니다.`,
  },
  reject: {
    status: "suspended",
    title: (name) => `${name}님의 가입을 거절할까요?`,
    body: () => (
      <p>
        로그인할 수 없고, 같은 이메일로 다시 가입할 수도 없습니다. 목록에는 '정지' 상태로
        남습니다. 나중에 받아들이려면 '정지 해제'를 누르세요.
      </p>
    ),
    confirmLabel: "가입 거절",
    pendingLabel: "거절 중…",
    done: (member) => `${member}의 가입을 거절했습니다.`,
  },
  suspend: {
    status: "suspended",
    title: (name) => `${name}님을 정지할까요?`,
    body: ({ role }) => (
      <>
        <ul className="list-disc pl-5">
          <li>모든 기기에서 로그아웃되고 다시 로그인할 수 없습니다.</li>
          <li>등록한 프로그램은 관리자에게만 보입니다.</li>
          <li>진행 중인 자동 정리는 취소됩니다.</li>
          <li>
            {role === "admin"
              ? "모든 회원의 쓰지 않은 재설정 링크가 무효가 됩니다. 이미 전달한 링크는 다시 만들어야 합니다."
              : "아직 쓰지 않은 재설정 링크는 무효가 됩니다."}
          </li>
        </ul>
        <p>정지를 풀면 로그인과 프로그램 공개가 원래대로 돌아옵니다.</p>
      </>
    ),
    confirmLabel: "정지",
    pendingLabel: "정지 중…",
    done: (member) => `${member}을 정지했습니다.`,
  },
  restore: {
    status: "active",
    title: (name) => `${name}님의 정지를 해제할까요?`,
    body: (member) => (
      <>
        <p>로그인할 수 있게 되고, 등록한 프로그램이 원래 공개 범위대로 다시 보입니다.</p>
        {adminNote(member)}
        <p className="rounded-control bg-warning-bg p-3 font-bold text-warning">
          가입을 거절했던 사람이라면 가입이 승인됩니다. 거절과 정지는 따로 기록되지 않아 구분해
          드릴 수 없습니다.
        </p>
      </>
    ),
    confirmLabel: "정지 해제",
    pendingLabel: "해제 중…",
    done: (member) => `${member}의 정지를 해제했습니다.`,
  },
};

function describeFailure(key: number, error: unknown): ConfirmFailure {
  if (!(error instanceof UnconfirmedError)) return { key, error };
  return {
    key,
    error: error.cause,
    note: "상태가 이미 바뀌었을 수 있습니다. 목록에서 확인해 주세요.",
  };
}

interface MemberStatusDialogProps {
  adminId: string;
  member: Member;
  action: StatusAction;
  /** `changed`가 없으면 찾을 수 없는 회원이다. */
  onDone: (changed: Member | undefined, message: string) => void;
  onCancel: () => void;
}

/** 승인, 가입 거절, 정지, 정지 해제의 확인 (4단계 UX 스펙 3.4) */
export function MemberStatusDialog({
  adminId,
  member,
  action,
  onDone,
  onCancel,
}: MemberStatusDialogProps) {
  const queryClient = useQueryClient();
  const text = actions[action];
  const change = useMutation({
    mutationFn: () => changeMemberStatus(queryClient, adminId, member, text.status),
    onSuccess: (changed) => {
      if (changed && isCurrentMember(queryClient, adminId)) storeMember(queryClient, changed);
    },
    onSettled: () => {
      void queryClient.invalidateQueries({ queryKey: membersKey });
      // 정지하거나 풀면 프로그램의 `owner.suspended`가 달라진다.
      void queryClient.invalidateQueries({ queryKey: programsKey });
    },
  });

  return (
    <ConfirmDialog
      title={text.title(member.name)}
      description={
        <div className="flex flex-col gap-3">
          <p className="font-bold">{member.email}</p>
          {text.body(member)}
        </div>
      }
      confirmLabel={text.confirmLabel}
      confirmVariant={text.status === "active" ? "primary" : "danger"}
      pendingLabel={text.pendingLabel}
      pending={change.isPending || change.isSuccess}
      failure={change.isError ? describeFailure(change.submittedAt, change.error) : undefined}
      onConfirm={() =>
        change.mutate(undefined, {
          onSuccess: (changed) =>
            onDone(changed, text.done(`${member.name}님(${member.email})`)),
        })
      }
      onCancel={onCancel}
    />
  );
}
