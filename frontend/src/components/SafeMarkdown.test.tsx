import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { readme, slowest, tooComplex } from "./markdown-samples";
import { SafeMarkdown } from "./SafeMarkdown";

function show(text: string): HTMLElement {
  return render(<SafeMarkdown>{text}</SafeMarkdown>).container;
}

describe("SafeMarkdown의 HTML", () => {
  it.each([
    ["<script>alert(1)</script>", ""],
    ['<img src=x onerror="alert(1)">', ""],
    ['<div id="a" class="b" style="color:red">줄 전체</div>', ""],
    ["앞 <!-- 주석 --> 뒤", "앞  뒤"],
    ['앞 <b onclick="alert(1)">굵게</b> <iframe src="https://evil.example"></iframe>뒤', "앞 굵게 뒤"],
    ['<a href="https://evil.example">글자</a>', "글자"],
    ["<svg onload='alert(1)'></svg>", ""],
  ])("%s의 태그를 없앤다", (text, shown) => {
    const container = show(text);
    expect(container.textContent!.trim()).toBe(shown);
    expect(
      container.querySelector("script, img, div div div, b, iframe, a, svg, [id], [style], [onclick]"),
    ).toBeNull();
  });

  it("글자로 적은 HTML은 글자로만 보여 준다", () => {
    const container = show("&lt;img src=x onerror=alert(1)&gt;\n\n`<script>`\n\n<svg/onload=alert(1)>");
    expect(container).toHaveTextContent("<img src=x onerror=alert(1)> <script> <svg/onload=alert(1)>");
    expect(container.querySelector("img, script, svg")).toBeNull();
  });
});

describe("SafeMarkdown의 링크", () => {
  it.each([
    ["[글](https://example.com/a?b=1)", "https://example.com/a?b=1"],
    ["[글](mailto:user@example.com)", "mailto:user@example.com"],
    ["<https://example.com>", "https://example.com/"],
    ["[글][1]\n\n[1]: https://example.com/ref", "https://example.com/ref"],
    // 브라우저가 이 사이트의 경로로 읽지 않게 완전한 주소로 바꾼다.
    ["[글](https:/admin/categories)", "https://admin/categories"],
  ])("%s는 새 탭으로 연다", (text, href) => {
    show(text);
    const link = screen.getByRole("link", { name: /\(새 탭\)$/ });
    expect(link).toHaveAttribute("href", href);
    expect(link).toHaveAttribute("target", "_blank");
    expect(link).toHaveAttribute("rel", "noopener noreferrer nofollow");
  });

  it.each([
    "[글자](javascript:alert(1))",
    "[글자](JaVaScRiPt:alert(1))",
    "[글자](&#106;avascript:alert(1))",
    "[글자](<java\tscript:alert(1)>)",
    "[글자](<\u0001javascript:alert(1)>)",
    "[글자](data:text/html,<script>alert(1)</script>)",
    "[글자](vbscript:msgbox)",
    "[글자](file:///etc/passwd)",
    "[글자](blob:https://example.com/1)",
    "[글자](ftp://example.com)",
    "[글자](irc://example.com)",
    "[글자](/admin/categories)",
    "[글자](admin)",
    "[글자](//evil.example)",
    "[글자](\\\\\\\\evil.example)",
    "[글자](#제목)",
    "[글자](?tag=a)",
    "[글자]()",
    "[글자][1]\n\n[1]: javascript:alert(1)",
  ])("%s는 글자만 남긴다", (text) => {
    const container = show(text);
    expect(container).toHaveTextContent(/^글자$/);
    expect(container.querySelector("a, [href]")).toBeNull();
  });

  it("회원이 정한 title과 코드의 언어 이름은 남기지 않는다", () => {
    const container = show('[글](https://example.com "제목")\n\n```evil-class\na\n```');
    expect(container.querySelector("[title], .language-evil-class")).toBeNull();
  });
});

describe("SafeMarkdown의 이미지", () => {
  it.each([
    "![설명](https://evil.example/a.png)",
    "![설명](/api/files/1)",
    "![설명](data:image/png;base64,AAAA)",
    "![설명][1]\n\n[1]: https://evil.example/a.png",
    // README의 배지. 빈 링크를 남기지 않는다.
    "[![설명](https://evil.example/a.png)](https://example.com)",
  ])("%s를 없앤다", (text) => {
    const container = show(text);
    expect(container.textContent).toBe("");
    expect(container.querySelector("img, picture, source, a, [src]")).toBeNull();
  });
});

describe("SafeMarkdown의 모양", () => {
  it("제목을 두 단계 낮춘다", () => {
    show("# 가\n\n## 나\n\n### 다\n\n#### 라\n\n##### 마\n\n###### 바");
    expect(screen.getAllByRole("heading").map(({ tagName }) => tagName)).toEqual([
      ..."345666".split("").map((level) => `H${level}`),
    ]);
  });

  it("기본 Markdown을 보여 준다", () => {
    const container = show("**굵게** *기울임*\n\n- 하나\n\n3. 셋\n\n> 인용\n\n---\n\n`코드`");
    for (const tag of ["strong", "em", "ul", "blockquote", "hr", "code"]) {
      expect(container.querySelector(tag)).toBeInTheDocument();
    }
    expect(container.querySelector("ol")).toHaveAttribute("start", "3");
  });

  it("코드 블록은 키보드로 스크롤할 수 있다", () => {
    show("```\nnpm install\n```");
    const code = screen.getByRole("region", { name: "코드" });
    expect(code).toHaveTextContent("npm install");
    expect(code).toHaveAttribute("tabindex", "0");
  });

  it("표, 취소선, 체크 목록, 주소는 입력한 글자 그대로다", () => {
    const text = "| 가 | 나 |\n|---|---|\n\n~~취소~~ https://example.com\n\n- [ ] 할 일";
    const container = show(text);
    expect(container).toHaveTextContent("| 가 | 나 | |---|---| ~~취소~~ https://example.com [ ] 할 일");
    expect(container.querySelector("table, del, input, a")).toBeNull();
  });
});

const NOTICE = "서식이 너무 복잡해 입력한 글자 그대로 보여 줍니다.";

// 실제로 멈추거나 탭이 죽지 않는지는 e2e/markdown-limits.spec.ts에서 본다.
describe("SafeMarkdown의 한도", () => {
  it.each(Object.entries(tooComplex))("%s: 원문과 이유를 보여 준다", (_, text) => {
    const start = performance.now();
    const container = show(text);
    expect(performance.now() - start).toBeLessThan(5_000);
    expect(screen.getByText(NOTICE)).toBeInTheDocument();
    expect(container.querySelector("ul, ol, blockquote, em, strong")).toBeNull();
    expect(container.lastElementChild!.lastElementChild!.textContent).toBe(text);
  });

  it.each(Object.entries(slowest))("%s: 얕게 그린다", (_, text) => {
    const container = show(text);
    let depth = 0;
    for (const element of container.querySelectorAll(":not(:has(*))")) {
      let count = 0;
      for (let node: Element | null = element; node && node !== container; count++) {
        node = node.parentElement;
      }
      depth = Math.max(depth, count);
    }
    expect(depth).toBeLessThan(40);
  });

  it("평범한 README는 그대로 그린다", () => {
    const container = show(readme);
    expect(screen.queryByText(NOTICE)).not.toBeInTheDocument();
    expect(container.querySelector("ul ul ul ul ul")).toHaveTextContent("5단");
    expect(container.querySelector("blockquote ol strong")).toHaveTextContent("굵게");
    expect(container.querySelectorAll("hr")).toHaveLength(3);
    expect(screen.getByRole("region", { name: "코드" })).toHaveTextContent("깊이 들여 쓴 코드");
    expect(screen.getAllByRole("link")).toHaveLength(100);
  });

  it("10단까지는 그리고 넘으면 원문이다", () => {
    const list = (levels: number) =>
      Array.from({ length: levels }, (_, level) => `${"  ".repeat(level)}- ${level + 1}단`).join("\n");
    expect(show(list(10)).querySelectorAll("ul")).toHaveLength(10);
    expect(show(list(11)).querySelector("ul")).toBeNull();
  });
});

describe("보여 줄 것이 없는 글", () => {
  it.each(["", "  \n", "<div>HTML</div>", "![그림](https://evil.example/a.png)", "- ![a](b)"])(
    "%j",
    (text) => {
      render(<SafeMarkdown whenEmpty="없음">{text}</SafeMarkdown>);
      expect(document.body).toHaveTextContent(/^없음$/);
    },
  );

  it("구분선만 있어도 보여 준다", () => {
    expect(show("---").querySelector("hr")).toBeInTheDocument();
  });
});

it("h3까지 쓰는 화면에서는 글의 제목을 h4부터 쓴다", () => {
  render(<SafeMarkdown topHeading={4}>{"# 하나\n## 둘\n### 셋\n###### 여섯"}</SafeMarkdown>);
  const levels = screen.getAllByRole("heading").map(({ tagName }) => tagName);
  expect(levels).toEqual(["H4", "H5", "H6", "H6"]);
});
