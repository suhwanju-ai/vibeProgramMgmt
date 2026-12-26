import { Component } from "react";

interface KeepFocusInPlaceProps {
  /** 이 값이 바뀌는 다시 그리기에서만 맞춘다. */
  revision: string;
}

interface Anchor {
  element: Element;
  top: number;
}

/**
 * 결과가 와서 위쪽 높이가 바뀌어도 입력 중인 칸이 화면에서 밀리지 않게 한다. 브라우저의 스크롤 앵커는
 * 화면 맨 위의 요소를 기준으로 하므로, 그 요소와 입력란 사이에 태그 목록 등이 생기면 막지 못한다.
 * 바뀌기 직전의 자리를 재는 방법은 클래스 컴포넌트에만 있다. 아무것도 그리지 않는다.
 */
export class KeepFocusInPlace extends Component<KeepFocusInPlaceProps> {
  override getSnapshotBeforeUpdate(previous: KeepFocusInPlaceProps): Anchor | null {
    const element = document.activeElement;
    if (previous.revision === this.props.revision || !element?.matches("input, select, textarea")) {
      return null;
    }
    return { element, top: element.getBoundingClientRect().top };
  }

  override componentDidUpdate(_props: unknown, _state: unknown, anchor: Anchor | null) {
    if (!anchor || document.activeElement !== anchor.element) return;
    const moved = anchor.element.getBoundingClientRect().top - anchor.top;
    if (moved !== 0) window.scrollBy({ top: moved, behavior: "instant" });
  }

  override render() {
    return null;
  }
}
