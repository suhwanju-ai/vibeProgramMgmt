import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useId, useRef, useState } from "react";

import { isOutcomeUnknown } from "../../api/errors";
import { buttonClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Dialog } from "../../components/Dialog";
import { controlClass, Field } from "../../components/Field";
import { formatDateTime } from "../../datetime";
import { isCurrentMember } from "../auth/session";
import { createResetLink, type Member, type ResetLink } from "./members";

interface ResetLinkDialogProps {
  adminId: string;
  member: Member;
  onClose: () => void;
  /** 찾을 수 없는 회원 */
  onGone: () => void;
}

/** 재설정 링크를 만들지 묻고, 만든 링크를 한 번 보여 준다 (4단계 UX 스펙 3.6). */
export function ResetLinkDialog({ adminId, member, onClose, onGone }: ResetLinkDialogProps) {
  const queryClient = useQueryClient();
  // 링크는 비밀 값이므로 이 상태에만 둔다. 요청의 결과로 돌려주면 캐시에 남는다.
  const [link, setLink] = useState<ResetLink>();
  const creation = useMutation({
    mutationFn: async (): Promise<"created" | "gone"> => {
      const created = await createResetLink(queryClient, adminId, member);
      if (!created) return "gone";
      // 기다리는 동안 다른 사람으로 바뀌었으면 버린다.
      if (isCurrentMember(queryClient, adminId)) setLink(created);
      return "created";
    },
  });

  if (link) return <LinkDialog member={member} link={link} onClose={onClose} />;
  return (
    <ConfirmDialog
      title={`${member.name}님의 비밀번호 재설정 링크를 만들까요?`}
      description={
        <div className="flex flex-col gap-3">
          <p className="font-bold">{member.email}</p>
          <p>
            링크는 30분 동안 한 번만 쓸 수 있습니다. 전에 만든 링크가 있으면 쓸 수 없게 됩니다.
          </p>
          <p>
            링크를 가진 사람은 누구나 이 회원의 비밀번호를 바꿀 수 있습니다. 본인이 요청했는지
            먼저 확인해 주세요.
          </p>
        </div>
      }
      confirmLabel="링크 만들기"
      confirmVariant="primary"
      pendingLabel="만드는 중…"
      pending={creation.isPending || creation.isSuccess}
      failure={
        creation.isError
          ? {
              key: creation.submittedAt,
              error: creation.error,
              note: isOutcomeUnknown(creation.error)
                ? "다시 만들면 앞의 링크는 무효가 됩니다."
                : undefined,
            }
          : undefined
      }
      onConfirm={() =>
        creation.mutate(undefined, {
          onSuccess: (outcome) => {
            if (outcome === "gone") onGone();
          },
        })
      }
      onCancel={onClose}
    />
  );
}

interface LinkDialogProps {
  member: Member;
  link: ResetLink;
  onClose: () => void;
}

function LinkDialog({ member, link, onClose }: LinkDialogProps) {
  const descriptionId = useId();
  const inputRef = useRef<HTMLTextAreaElement>(null);
  const [copyResult, setCopyResult] = useState("");
  // HTTPS가 아닌 주소에서는 브라우저가 복사 기능을 주지 않는다.
  const canCopy = Boolean(navigator.clipboard);

  async function copy() {
    // 같은 글을 다시 넣으면 읽히지 않으므로 먼저 비운다.
    setCopyResult("");
    try {
      await navigator.clipboard.writeText(link.url);
      setCopyResult("복사했습니다.");
    } catch {
      setCopyResult("복사하지 못했습니다. 링크를 골라 직접 복사해 주세요.");
    }
  }

  return (
    <Dialog title="재설정 링크를 만들었습니다" describedBy={descriptionId} onClose={onClose}>
      <p>
        <bdi>{member.name}</bdi> · {member.email}
      </p>
      <Field label="재설정 링크">
        {(control) => (
          <textarea
            {...control}
            ref={inputRef}
            readOnly
            rows={4}
            value={link.url}
            className={`${controlClass} py-2 font-mono break-all`}
            onFocus={() => inputRef.current?.select()}
            // 누르면 초점을 받은 뒤 선택이 풀린다.
            onClick={() => inputRef.current?.select()}
          />
        )}
      </Field>
      <div id={descriptionId} className="flex flex-col gap-1">
        <p>{formatDateTime(link.expires_at)}까지 한 번만 쓸 수 있습니다.</p>
        <p>창을 닫으면 이 링크를 다시 볼 수 없습니다. 본인에게만 전달해 주세요.</p>
      </div>
      <p role="status" className="min-h-6 text-label">
        {copyResult}
      </p>
      <div className="flex flex-col gap-3 md:flex-row md:justify-end">
        {canCopy && (
          <button type="button" className={buttonClass("primary")} onClick={() => void copy()}>
            링크 복사
          </button>
        )}
        <button type="button" className={buttonClass("secondary")} onClick={onClose}>
          닫기
        </button>
      </div>
    </Dialog>
  );
}
