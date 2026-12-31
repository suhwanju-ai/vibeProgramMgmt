import { type ReactElement, type ReactNode, useMemo } from "react";
import Markdown, { type Components, type Options } from "react-markdown";
import rehypeSanitize from "rehype-sanitize";

import { externalUrl, linkProtocols } from "../external-url";
import { limitMarkdown } from "./markdown-limits";

/** 기본 Markdown이 만드는 것만 남긴다. 이미지는 없으므로 빠지고, 여기 없는 속성은 모두 지워진다. */
const rehypePlugins: NonNullable<Options["rehypePlugins"]> = [
  [
    rehypeSanitize,
    {
      tagNames: [
        ...["h1", "h2", "h3", "h4", "h5", "h6", "p", "br", "hr", "blockquote"],
        ...["strong", "em", "code", "pre", "ul", "ol", "li", "a"],
      ],
      attributes: { a: ["href"], ol: ["start"] },
      protocols: { href: ["http", "https", "mailto"] },
    },
  ],
];

type HastNode = NonNullable<Parameters<NonNullable<Options["allowElement"]>>[0]>;

const hasText = (node: HastNode["children"][number]): boolean =>
  node.type === "text" ? node.value.trim() !== "" : "children" in node && node.children.some(hasText);
/** 구분선만 있는 글도 보여 줄 것이 있다. */
const isVisible = (node: HastNode["children"][number]): boolean =>
  hasText(node) ||
  ("children" in node && (node.tagName === "hr" || node.children.some(isVisible)));

const linkClass = "text-primary underline underline-offset-4 hover:text-primary-hover";
const smallHeading = ({ children }: { children?: ReactNode }) => (
  <h6 className="text-label">{children}</h6>
);

/** 글의 제목을 몇 단계부터 쓸지. 화면의 제목 아래에 들어가게 낮춘다. */
type TopHeading = 3 | 4;

const headings: Record<TopHeading, Components> = {
  // 화면의 h1, h2와 겹치지 않게 두 단계 낮춘다.
  3: {
    h1: ({ children }) => <h3 className="text-heading">{children}</h3>,
    h2: ({ children }) => <h4 className="font-bold">{children}</h4>,
    h3: ({ children }) => <h5 className="text-label">{children}</h5>,
    h4: smallHeading,
    h5: smallHeading,
    h6: smallHeading,
  },
  // h3까지 화면이 쓰는 곳
  4: {
    h1: ({ children }) => <h4 className="font-bold">{children}</h4>,
    h2: ({ children }) => <h5 className="text-label">{children}</h5>,
    h3: smallHeading,
    h4: smallHeading,
    h5: smallHeading,
    h6: smallHeading,
  },
};

const components: Components = {
  // 이미지만 있던 문단이 빈 간격으로 남지 않게 한다.
  p: ({ children }) => <p className="empty:hidden">{children}</p>,
  // 상대 경로는 rehype-sanitize가 막지 않으므로 여기서 막는다.
  a: ({ node, href, children }) => {
    const url = externalUrl(href ?? null, linkProtocols);
    if (!url) return children;
    // 이미지만 있던 링크는 이미지가 빠지면 이름이 없다.
    if (!node?.children.some(hasText)) return null;
    return (
      <a
        href={url.href}
        target="_blank"
        rel="noopener noreferrer nofollow"
        className={linkClass}
      >
        {children}
        <span className="sr-only"> (새 탭)</span>
      </a>
    );
  },
  ul: ({ children }) => <ul className="flex list-disc flex-col gap-1 pl-6">{children}</ul>,
  ol: ({ start, children }) => (
    <ol start={start} className="flex list-decimal flex-col gap-1 pl-6">
      {children}
    </ol>
  ),
  blockquote: ({ children }) => (
    <blockquote className="flex flex-col gap-3 border-l-4 border-line pl-4 text-muted">
      {children}
    </blockquote>
  ),
  hr: () => <hr className="border-line" />,
  code: ({ children }) => (
    <code className="rounded-control bg-paper px-1 font-mono">{children}</code>
  ),
  pre: ({ children }) => (
    <pre
      role="region"
      aria-label="코드"
      tabIndex={0}
      className="overflow-x-auto rounded-control bg-paper p-4 [overflow-wrap:normal] *:p-0"
    >
      {children}
    </pre>
  ),
};

/** 한도를 넘은 글을 입력한 글자 그대로 보여 준다. */
const PlainText = ({ text }: { text: string }) => (
  <>
    <p className="text-caption text-muted">
      서식이 너무 복잡해 입력한 글자 그대로 보여 줍니다.
    </p>
    <p className="whitespace-pre-wrap">{text}</p>
  </>
);

function render(text: string, topHeading: TopHeading): ReactElement | null {
  let isEmpty = true;
  const checkEmpty = () => (tree: { children: HastNode["children"] }) => {
    isEmpty = !tree.children.some(isVisible);
  };
  let content: ReactElement;
  try {
    // 훅이 없는 함수라 바로 부를 수 있다. 한도를 넘었을 때 화면이 아니라 여기서 잡는다.
    content = Markdown({
      children: text,
      skipHtml: true,
      remarkPlugins: [limitMarkdown],
      rehypePlugins: [...rehypePlugins, checkEmpty],
      components: { ...components, ...headings[topHeading] },
    });
  } catch {
    // 한도 말고 라이브러리의 오류여도 글 하나 때문에 화면 전체를 잃지 않게 한다.
    content = <PlainText text={text} />;
    isEmpty = false;
  }
  return isEmpty ? null : <div className="flex min-w-0 flex-col gap-3">{content}</div>;
}

/**
 * 회원이 쓴 Markdown을 보여 주는 유일한 방법 (UX 스펙 3.4).
 * HTML과 이미지는 없애고, 링크는 http, https, mailto만 남긴다. 남는 것이 없으면 `null`이다.
 */
export function useSafeMarkdown(
  text: string,
  topHeading: TopHeading = 3,
): ReactElement | null {
  return useMemo(() => render(text, topHeading), [text, topHeading]);
}

/** 보여 줄 것이 없으면 `whenEmpty`를 대신 보여 준다. */
export function SafeMarkdown({
  children,
  whenEmpty = null,
  topHeading,
}: {
  children: string;
  whenEmpty?: ReactNode;
  topHeading?: TopHeading;
}) {
  return useSafeMarkdown(children, topHeading) ?? whenEmpty;
}
