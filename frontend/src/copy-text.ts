/** 복사할 방법이 있는가. 없으면 버튼을 그리지 않는다. */
export const canCopyText = () =>
  Boolean(navigator.clipboard) || typeof document.execCommand === "function";

/**
 * 글을 클립보드에 넣는다. 못 하면 오류를 던진다.
 * localhost가 아닌 http 주소에서는 브라우저가 `navigator.clipboard`를 주지 않아 이전 방식으로 복사한다.
 */
export async function copyText(text: string) {
  if (navigator.clipboard) return navigator.clipboard.writeText(text);

  const focused = document.activeElement as HTMLElement | null;
  const area = document.createElement("textarea");
  area.value = text;
  area.readOnly = true;
  area.style.position = "fixed";
  area.style.opacity = "0";
  // 열린 대화 상자 밖의 요소는 초점을 받지 못한다.
  (document.querySelector("dialog[open]") ?? document.body).append(area);
  try {
    area.focus({ preventScroll: true });
    area.select();
    if (!document.execCommand("copy")) throw new Error("copy failed");
  } finally {
    area.remove();
    focused?.focus({ preventScroll: true });
  }
}
