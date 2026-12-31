import { useEffect, useId, useRef, useState } from "react";

import { buttonClass } from "../../components/button-class";
import { InlineAlert } from "../../components/InlineAlert";
import { type Notice, StatusNotice } from "../../components/StatusNotice";
import type { Program } from "../programs/program";
import { useUrlConfirmation } from "./url-confirmation";

const isUnconfirmed = ({ is_owner, repository_check }: Program) =>
  is_owner && repository_check?.error_code === "TOKEN_URL_NOT_CONFIRMED";

/** 어느 주소의 어느 확인 결과인지 */
const resultKey = ({ github_url, repository_check }: Program) =>
  `${github_url} ${repository_check?.checked_at}`;

/**
 * 소유자가 저장하지 않은 주소라 토큰을 쓰지 않았을 때의 `주소 다시 저장`.
 * 저장하면 버튼이 사라지므로 결과를 알리도록, 할 일이 없을 때도 이 컴포넌트는 남긴다.
 */
export function UrlConfirmation({ memberId, program }: { memberId: string; program: Program }) {
  const { confirm, isPending, failure } = useUrlConfirmation(memberId, program);
  const [notice, setNotice] = useState<Notice>();
  /** 저장소 변경 알림이 있으면 저장한 뒤에도 다음 확인까지 옛 이유가 남는다. 그동안 버튼을 숨긴다. */
  const [savedKey, setSavedKey] = useState<string>();
  const noticeRef = useRef<HTMLParagraphElement>(null);
  const urlId = useId();
  const consentId = useId();
  const showsButton = isUnconfirmed(program) && resultKey(program) !== savedKey;

  // 저장한 뒤 다시 할 일이 생겼으면 '곧 확인합니다'는 지난 말이다.
  const shownNotice = showsButton && savedKey !== undefined ? undefined : notice;

  // 누른 버튼이 사라졌거나 주소가 바뀌었을 수 있으므로 결과로 옮긴다.
  // 새 프로그램보다 알림이 먼저 그려지기도 하므로 실제로 보일 때를 기다린다.
  useEffect(() => {
    if (shownNotice) noticeRef.current?.focus();
  }, [shownNotice]);

  function save() {
    setNotice(undefined);
    setSavedKey(undefined);
    confirm(({ program: latest, isConflict }) => {
      if (!isConflict) {
        setSavedKey(resultKey(latest));
        setNotice({
          message: "주소를 저장했습니다. 저장소를 곧 확인합니다. 결과는 이 화면을 다시 열면 보입니다.",
        });
      } else {
        setNotice({
          message: isUnconfirmed(latest)
            ? "그사이 프로그램이 바뀌었습니다. 주소를 확인한 뒤 다시 눌러 주세요."
            : "그사이 프로그램이 바뀌어 최신 내용을 불러왔습니다.",
          tone: "info",
        });
      }
    });
  }

  return (
    <>
      {shownNotice && (
        <StatusNotice ref={noticeRef} tone={shownNotice.tone}>
          {shownNotice.message}
        </StatusNotice>
      )}
      {showsButton && (
        <>
          <p id={urlId}>
            지금 주소: <span className="break-all">{program.github_url}</span>
          </p>
          <p id={consentId}>다시 저장하면 이 주소를 확인할 때 내 GitHub 토큰을 씁니다.</p>
          <button
            type="button"
            aria-describedby={`${urlId} ${consentId}`}
            aria-disabled={isPending}
            className={`${buttonClass("secondary")} self-start aria-disabled:cursor-default aria-disabled:opacity-70`}
            onClick={() => {
              if (!isPending) save();
            }}
          >
            {isPending ? "저장하는 중…" : "주소 다시 저장"}
          </button>
          <p role="status" className="sr-only">
            {isPending && "저장하는 중…"}
          </p>
          {failure && <InlineAlert key={failure.key} error={failure.error} />}
        </>
      )}
    </>
  );
}
