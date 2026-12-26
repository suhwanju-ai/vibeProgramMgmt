/**
 * 회원이 쓴 Markdown이 화면을 멈추지 않게 하는 한도.
 *
 * 목록과 인용을 수백 번 겹치면 읽는 데 몇 초가 걸리고, 그리면 Chrome의 탭이 죽는다. 강조와 링크 기호가 한 문단에 수천 개면
 * 짝을 찾는 데 오래 걸린다. 글자를 미리 세지 않고 파서가 실제로 연 깊이와 기호를 세어, 넘는 순간 읽기를 그만둔다.
 */
export class MarkdownLimitError extends Error {}

/** 목록과 인용을 겹칠 수 있는 수. 더 겹치면 360px에서 글이 들어갈 자리도 없다. */
const MAX_CONTAINERS = 10;
/** 읽은 트리의 깊이. 목록 한 단이 두 층이고, 안쪽의 강조와 링크에 10층을 남긴다. */
const MAX_TREE_DEPTH = 2 * MAX_CONTAINERS + 10;
/** 한 문단에 쓸 수 있는 강조와 링크 기호(`*`, `_`, `[`, `]`)의 수 */
const MAX_INLINE_MARKERS = 500;
/** 한 문단에 쓸 수 있는 `<?`와 `<!`의 수. 닫지 않으면 하나마다 문단 끝까지 읽는다. `<b>` 같은 태그는 세지 않는다. */
const MAX_HTML_OPENINGS = 50;

/** micromark 확장에서 쓰는 만큼만 적은 타입 */
type State = (code: number | null) => State | undefined;
interface Context {
  events: ["enter" | "exit", { type: string }, unknown][];
}
type Tokenize = (
  this: Context,
  effects: { enter: (type: string) => void; consume: (code: number | null) => void },
  ok: State,
  nok: State,
) => State;

const isContainer = (type: string) =>
  type === "blockQuote" || type === "listOrdered" || type === "listUnordered";

/** 목록이나 인용의 첫 글자에서 불린다. 세기만 하고 읽는 일은 기본 규칙에 넘긴다. */
function makeContainerCounter(): Tokenize {
  // 처음부터 다시 세지 않게 어디까지 셌는지 기억한다. 파서가 앞쪽에 끼워 넣으면 마지막 이벤트가 달라져 다시 센다.
  let length = 0;
  let last: unknown;
  let depth = 0;
  return function (_effects, _ok, nok) {
    return (code) => {
      const { events } = this;
      if (length === 0 || events[length - 1] !== last) length = depth = 0;
      for (; length < events.length; length++) {
        const [kind, token] = events[length]!;
        if (isContainer(token.type)) depth += kind === "enter" ? 1 : -1;
      }
      last = events[length - 1];
      if (depth > MAX_CONTAINERS) throw new MarkdownLimitError();
      return nok(code);
    };
  };
}

/** 강조나 링크 기호에서 불린다. 이어진 기호를 한 번에 센다. */
function makeMarkerCounter(): Tokenize {
  // 문단마다 `this`가 다르다.
  const counts = new WeakMap<Context, number>();
  return function (effects, _ok, nok) {
    return (marker) => {
      effects.enter("data");
      let count = counts.get(this) ?? 0;
      const next: State = (code) => {
        if (code !== marker) {
          counts.set(this, count);
          return nok(code);
        }
        count += 1;
        if (count > MAX_INLINE_MARKERS) throw new MarkdownLimitError();
        effects.consume(code);
        return next;
      };
      return next(marker);
    };
  };
}

/** `<`에서 불린다. 주석(`<!--`)과 처리 명령(`<?`)의 시작만 센다. */
function makeHtmlCounter(): Tokenize {
  const counts = new WeakMap<Context, number>();
  return function (effects, _ok, nok) {
    return (code) => {
      effects.enter("data");
      effects.consume(code);
      return (next) => {
        if (next === 33 || next === 63) {
          const count = (counts.get(this) ?? 0) + 1;
          if (count > MAX_HTML_OPENINGS) throw new MarkdownLimitError();
          counts.set(this, count);
        }
        return nok(next);
      };
    };
  };
}

const constructsFor = (characters: string, tokenize: Tokenize) =>
  Object.fromEntries(
    [...characters].map((character) => [character.charCodeAt(0), { tokenize, partial: true }]),
  );

interface TreeNode {
  type: string;
  children?: TreeNode[];
}

/** 파서는 한도를 넘게 연 다음 기호에서 멈추므로 한 단을 넘긴 글은 여기서 거른다. */
function checkDepth({ type, children }: TreeNode, depth = 0, containers = 0) {
  if (type === "list" || type === "blockquote") containers += 1;
  if (depth > MAX_TREE_DEPTH || containers > MAX_CONTAINERS) throw new MarkdownLimitError();
  children?.forEach((child) => checkDepth(child, depth + 1, containers));
}

/** remark 플러그인. 한도를 넘으면 `MarkdownLimitError`를 던진다. */
export function limitMarkdown(this: { data: () => object }) {
  const data = this.data() as { micromarkExtensions?: object[] };
  (data.micromarkExtensions ??= []).push({
    document: constructsFor(">*+-0123456789", makeContainerCounter()),
    text: {
      ...constructsFor("*_[]", makeMarkerCounter()),
      ...constructsFor("<", makeHtmlCounter()),
    },
  });
  return (tree: TreeNode) => checkDepth(tree);
}
