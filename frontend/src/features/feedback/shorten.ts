const MAX_CHARACTERS = 300;
const MAX_LINES = 6;

/** 300자나 6줄을 넘는 글의 앞부분과 `…`. 넘지 않으면 `undefined`다. */
export function shorten(text: string): string | undefined {
  const lines = text.split("\n").slice(0, MAX_LINES).join("\n");
  const head = [...lines].slice(0, MAX_CHARACTERS).join("");
  return head.length < text.length ? `${head.trimEnd()}…` : undefined;
}
