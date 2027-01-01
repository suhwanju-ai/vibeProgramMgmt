import type { SafeMarkdown } from "../../components/SafeMarkdown";

let Markdown: typeof SafeMarkdown | undefined;

/**
 * 패널은 첫 화면부터 있지만 Markdown 라이브러리는 커서, 첫 질문의 답을 기다리는 동안 받는다.
 * 받지 못해도 답은 잃지 않는다. 다음 질문에서 다시 받는다.
 */
export async function loadMarkdown() {
  try {
    Markdown ??= (await import("../../components/SafeMarkdown")).SafeMarkdown;
  } catch {
    // 아래에서 글자 그대로 보여 준다.
  }
}

/** AI의 답. `SafeMarkdown`으로만 꾸민다. */
export function AnswerText({ children }: { children: string }) {
  if (!Markdown) return <p className="whitespace-pre-wrap">{children}</p>;
  return (
    <Markdown
      topHeading={4}
      whenEmpty={<p className="text-muted">보여 줄 수 있는 답이 없습니다. 다시 물어보세요.</p>}
    >
      {children}
    </Markdown>
  );
}
