/** `SafeMarkdown`의 한도를 시험하는 글. Vitest와 Playwright가 함께 쓴다. 회원이 넣을 수 있는 10,000자 안이다. */
const MAX = 10_000;

/** 줄마다 `perLine`단씩 들여 써서 이어 겹친 목록 */
function nestedList(lines: number, perLine: number): string {
  return Array.from({ length: lines }, (_, line) => {
    const width = 2 * perLine * line;
    return `${"\t".repeat(width >> 2)}${" ".repeat(width % 4)}${"- ".repeat(perLine)}a\n`;
  }).join("");
}
const withBlankLines = (text: string) => `${text}${"\n".repeat(MAX - 1 - text.length)}b`;
/** 서버가 앞뒤 공백을 없애므로 글자로 끝낸다. */
const fill = (unit: string) => `${unit.repeat(MAX / unit.length).slice(0, MAX - 1).trimEnd()}b`;
/** `start` 다음 줄부터 `unit`으로 채운다. */
const fillAfter = (start: string, unit: string) =>
  `${start}${/\s$/.test(start) ? "" : "\n"}${unit.repeat(MAX)}`.slice(0, MAX - 1).trimEnd() + "b";

/** 한도를 넘어 원문으로 보이는 글 */
export const tooComplex: Record<string, string> = {
  "줄마다 99단씩 792단": nestedList(8, 99).trimEnd(),
  "693단과 빈 줄": withBlankLines(nestedList(7, 99)),
  "줄마다 9단씩 겹친 목록": nestedList(20, 9).trimEnd(),
  "줄마다 1단씩 겹친 목록": nestedList(90, 1).trimEnd(),
  "한 줄에 겹친 인용": fill(">"),
  "인용과 목록을 섞은 겹침": fill("> - 1. * + "),
  "강조 기호 반복": fill("*_a"),
  "이어진 강조 기호": `${"*".repeat(4_999)}a${"*".repeat(4_999)}`,
  "겹친 강조": `${"*a ".repeat(1_666)}${"a* ".repeat(1_666)}`.trimEnd(),
  "이미지 괄호": `${"![".repeat(1_999)}${"](a)".repeat(1_500)}`,
  "링크 괄호": `${"[".repeat(3_000)}${"](a)".repeat(1_700)}`,
  "강조와 링크를 섞은 겹침": fill("*a _b [c **d "),
  "닫지 않은 HTML 주석": fill("a<!--"),
  "10단 안의 닫지 않은 처리 명령": fillAfter(`${"- ".repeat(10)}${"a<?".repeat(2_000)}`.slice(0, 6_000), "a\n"),
  "인용 안의 줄마다 닫지 않은 처리 명령": fillAfter(`${"> ".repeat(10)}${"a<?\n".repeat(1_250)}`, "`\n"),
  "목록 안의 줄마다 닫지 않은 처리 명령": fillAfter("- ".repeat(10), "a<?\n"),
};

/** 한도 안에서 가장 오래 걸린 글 */
export const slowest: Record<string, string> = {
  "10단과 빈 줄": withBlankLines(nestedList(1, 10)),
  "줄마다 새 10단": fill(`${"- ".repeat(10)}a\n`),
  "인용과 빈 줄": fill("> \n\n"),
  "섞은 겹침과 빈 줄": fill("\n\n+ 1. >"),
  "번갈아 바뀌는 목록": fill("- a\n+ b\n"),
  "문단마다 닫지 않은 처리 명령": fill(`${"- ".repeat(10)}${"a<?".repeat(50)}\n\n`),
  "한도만큼 닫지 않은 처리 명령": fillAfter(`${"- ".repeat(10)}${"a<?".repeat(50)}\n`, "a\n"),
  "10단 인용에 이어지는 줄": fillAfter("> ".repeat(10), "a\n"),
  "문단마다 가득 찬 이미지 괄호": fill(`${"![".repeat(125)}${"](a)".repeat(125)}\n\n`),
  "표 모양": fill("| *a* | [b](c) |\n|---|---|\n\n"),
};

export const readme = [
  "# 도구",
  `- 1단\n  - 2단\n    - 3단\n      - 4단\n        - 5단 *기울임*`,
  "> 1. 인용 안의 **굵게**",
  "*".repeat(300),
  "_".repeat(300),
  "-".repeat(300),
  `${"<b>굵게</b><br> ".repeat(60)}<!-- 주석 --> \`${"<?".repeat(60)}\``,
  `\`\`\`\n${" ".repeat(120)}깊이 들여 쓴 코드\n${"*".repeat(600)}\n\`\`\``,
  Array.from({ length: 100 }, (_, i) => `[링크 ${i}](https://example.com/${i})`).join(" "),
].join("\n\n");
