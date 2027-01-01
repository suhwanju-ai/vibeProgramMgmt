import "@testing-library/jest-dom/vitest";
import { cleanup, configure } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// jsdom에는 scrollTo가 없다.
window.scrollTo = vi.fn();

// jsdom에는 대화 상자를 여닫는 기능도 없다. 뒤쪽을 막거나 초점을 가두는 동작은 흉내 내지 않는다.
HTMLDialogElement.prototype.showModal = function () {
  this.open = true;
};
HTMLDialogElement.prototype.show = function () {
  this.open = true;
};
HTMLDialogElement.prototype.close = function () {
  this.open = false;
};

// jsdom은 창의 너비도 따지지 않는다. 768px 이상인 화면으로 시험한다.
window.matchMedia = (media) =>
  Object.assign(new EventTarget(), {
    matches: true,
    media,
    onchange: null,
    addListener: () => {},
    removeListener: () => {},
  });

afterEach(cleanup);

// 기본 1초는 다른 작업과 함께 돌리면 넘기도 한다.
configure({ asyncUtilTimeout: 3_000 });

// jsdom에는 고른 파일을 보여 주는 주소도 없다.
URL.createObjectURL = () => "blob:test";
URL.revokeObjectURL = () => {};

// jsdom은 배치를 계산하지 않아 크기를 알려 주는 기능도 없다.
globalThis.ResizeObserver = class {
  observe() {}
  unobserve() {}
  disconnect() {}
};

// jsdom에는 요소로 스크롤하는 기능도 없다.
Element.prototype.scrollIntoView = () => {};
