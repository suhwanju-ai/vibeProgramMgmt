import { afterEach, describe, expect, it, vi } from "vitest";

import { canCopyText, copyText } from "./copy-text";

// jsdom에는 navigator.clipboard도 execCommand도 없다. 암호화하지 않는 http 주소의 브라우저에는 뒤의 것만 있다.
function useExecCommand(run: () => boolean) {
  const execCommand = vi.fn(run);
  Object.defineProperty(document, "execCommand", { configurable: true, value: execCommand });
  return execCommand;
}

afterEach(() => {
  Reflect.deleteProperty(document, "execCommand");
  Reflect.deleteProperty(navigator, "clipboard");
  document.body.replaceChildren();
});

describe("copyText", () => {
  it("navigator.clipboard가 있으면 그것을 쓴다", async () => {
    const writeText = vi.fn().mockResolvedValue(undefined);
    Object.defineProperty(navigator, "clipboard", { configurable: true, value: { writeText } });
    const execCommand = useExecCommand(() => true);
    await copyText("값");
    expect(writeText).toHaveBeenCalledWith("값");
    expect(execCommand).not.toHaveBeenCalled();
  });

  it("없으면 열린 대화 상자 안에서 골라 복사하고 초점을 되돌린다", async () => {
    document.body.innerHTML = "<dialog open><button>복사</button></dialog>";
    const button = document.querySelector("button")!;
    button.focus();
    let selected: string | undefined;
    const execCommand = useExecCommand(() => {
      const area = document.activeElement as HTMLTextAreaElement;
      selected = area.value.slice(area.selectionStart, area.selectionEnd);
      return area.closest("dialog") !== null;
    });
    await copyText("https://example.com/#token=a");
    expect(execCommand).toHaveBeenCalledWith("copy");
    expect(selected).toBe("https://example.com/#token=a");
    expect(button).toHaveFocus();
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("브라우저가 거절하면 오류를 던지고 흔적을 남기지 않는다", async () => {
    useExecCommand(() => false);
    await expect(copyText("값")).rejects.toThrow();
    expect(document.querySelector("textarea")).toBeNull();
  });

  it("방법이 하나도 없을 때만 복사할 수 없다고 한다", () => {
    expect(canCopyText()).toBe(false);
    useExecCommand(() => true);
    expect(canCopyText()).toBe(true);
  });
});
