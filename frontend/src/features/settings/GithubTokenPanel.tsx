import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import { flushSync } from "react-dom";

import { isOutcomeUnknown } from "../../api/errors";
import { buttonClass, textLinkClass } from "../../components/button-class";
import { ConfirmDialog } from "../../components/ConfirmDialog";
import { Panel } from "../../components/Panel";
import { formatDateTime } from "../../datetime";
import {
  assertSameMember,
  type Me,
  recheckMember,
  updateGithubToken,
} from "../auth/session";
import { BackgroundCheckChoice } from "./BackgroundCheckChoice";
import { deleteGithubToken } from "./github-token";
import { GithubTokenForm } from "./GithubTokenForm";

const notices = {
  registered: "토큰을 등록했습니다.",
  replaced: "토큰을 교체했습니다.",
  deleted: "토큰을 삭제했습니다.",
  allowed:
    "허용했습니다. 내 프로그램의 저장소를 곧 확인합니다. 결과는 프로그램 상세에서 볼 수 있습니다.",
  disallowed: "저장소 확인에 이 토큰을 쓰지 않습니다.",
};

export function GithubTokenPanel({ me }: { me: Me }) {
  const { github_token: token } = me;
  const queryClient = useQueryClient();
  const [notice, setNotice] = useState<keyof typeof notices>();
  const [confirming, setConfirming] = useState(false);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const deleteButtonRef = useRef<HTMLButtonElement>(null);

  const deletion = useMutation({
    mutationFn: async () => {
      await assertSameMember(queryClient, me.id);
      return deleteGithubToken();
    },
    onSuccess: () =>
      updateGithubToken(queryClient, me.id, {
        registered: false,
        last4: null,
        updated_at: null,
        allow_background_check: false,
      }),
    // 응답만 잃고 삭제는 됐을 수 있다.
    onError: (error) => {
      if (isOutcomeUnknown(error)) recheckMember(queryClient);
    },
  });

  // 삭제했거나, 다시 확인해 보니 이미 없으면 대화 상자와 삭제 버튼이 함께 사라진다.
  useEffect(() => {
    if (token.registered || !confirming) return;
    setConfirming(false);
    headingRef.current?.focus();
  }, [token.registered, confirming]);

  function closeDialog() {
    // 대화 상자가 닫혀야 뒤쪽 버튼이 초점을 받을 수 있다.
    flushSync(() => setConfirming(false));
    deleteButtonRef.current?.focus();
  }

  return (
    <Panel title="GitHub 토큰" headingRef={headingRef}>
      <p className="text-muted">
        본인의 비공개 저장소를 읽을 때 사용합니다. 공개 저장소만 쓰더라도 등록하면 GitHub 호출
        한도가 늘어납니다.
      </p>
      <div className="flex flex-col gap-2">
        {token.registered ? (
          <>
            <p>
              등록됨 · 끝 4자리 <span className="font-mono">{token.last4}</span> ·{" "}
              {formatDateTime(token.updated_at)} 저장
            </p>
            <p className="text-caption text-muted">
              토큰이 유효한지는 확인하지 않습니다. 만료일은 GitHub에서 확인해 주세요.
            </p>
          </>
        ) : (
          <p>등록된 토큰이 없습니다.</p>
        )}
        {/* 글이 바뀔 때 읽히도록 자리는 항상 둔다. */}
        <div role="status">
          {notice && (
            <p className="mt-2 rounded-control border border-success bg-success-bg p-4 text-success">
              {notices[notice]}
            </p>
          )}
        </div>
      </div>
      {token.registered && (
        <BackgroundCheckChoice
          memberId={me.id}
          allowed={token.allow_background_check}
          onChange={() => setNotice(undefined)}
          onSaved={(allowed) => setNotice(allowed ? "allowed" : "disallowed")}
          onGone={() => headingRef.current?.focus()}
        />
      )}
      <GithubTokenForm
        memberId={me.id}
        registered={token.registered}
        allowed={token.allow_background_check}
        onSubmit={() => setNotice(undefined)}
        onSaved={setNotice}
      />
      {token.registered && (
        <div>
          <button
            ref={deleteButtonRef}
            type="button"
            className={buttonClass("danger")}
            onClick={() => {
              setNotice(undefined);
              deletion.reset();
              setConfirming(true);
            }}
          >
            토큰 삭제
          </button>
        </div>
      )}
      <details open={!token.registered} className="border-t border-line pt-4">
        <summary className="min-h-11 cursor-pointer content-center text-label">
          토큰 만드는 법
        </summary>
        <ol className="flex list-decimal flex-col gap-2 pl-5">
          <li>
            GitHub에서 fine-grained 토큰을 만듭니다.{" "}
            <a
              href="https://github.com/settings/personal-access-tokens/new"
              target="_blank"
              rel="noopener noreferrer"
              className={textLinkClass}
            >
              GitHub 토큰 만들기(새 탭)
            </a>
          </li>
          <li>필요한 저장소만 고릅니다.</li>
          <li>권한은 Metadata 읽기와 Contents 읽기만 켭니다.</li>
        </ol>
      </details>
      <p className="text-caption text-muted">
        이 토큰은 본인의 작업에만 씁니다. 위에서 허용하면 내 프로그램의 저장소 확인에도 씁니다.
        관리자도 볼 수 없습니다.
      </p>
      {confirming && token.registered && (
        <ConfirmDialog
          title="토큰을 삭제할까요?"
          description={`포털에서 비공개 저장소를 읽을 수 없게 됩니다. ${
            token.allow_background_check ? "비공개 저장소의 변경도 확인할 수 없게 됩니다. " : ""
          }GitHub에 있는 토큰은 그대로 남으니 필요 없으면 GitHub에서도 삭제해 주세요.`}
          confirmLabel="토큰 삭제"
          pendingLabel="토큰 삭제 중…"
          pending={deletion.isPending}
          failure={
            deletion.isError
              ? { key: deletion.submittedAt, error: deletion.error }
              : undefined
          }
          onConfirm={() =>
            deletion.mutate(undefined, { onSuccess: () => setNotice("deleted") })
          }
          onCancel={closeDialog}
        />
      )}
    </Panel>
  );
}
