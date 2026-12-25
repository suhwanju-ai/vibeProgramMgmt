import { matchPath } from "react-router";

const TOKEN_PREFIX = "#token=";

/*
 * 재설정 링크의 토큰은 비밀 값이다. 주소에서 바로 지우고 메모리에만 둔다.
 * 저장소, 주소 기록, 로그, 라우터 상태에 남기지 않는다.
 */
let waitingToken: string | undefined;
let listener: ((token: string) => void) | undefined;

function captureToken() {
  const { pathname, search, hash } = window.location;
  if (!matchPath("/reset-password", pathname) || !hash.startsWith(TOKEN_PREFIX)) return;

  window.history.replaceState(window.history.state, "", pathname + search);
  const token = hash.slice(TOKEN_PREFIX.length);
  if (listener) listener(token);
  else waitingToken = token;
}

/**
 * 라우터를 만들기 전에 부른다. 그래야 로그인 상태를 확인하는 동안에도 주소에 토큰이 남지 않고,
 * 열린 탭에 링크를 붙여 넣었을 때도 라우터보다 먼저 지운다.
 */
export function watchResetLink(): () => void {
  captureToken();
  window.addEventListener("popstate", captureToken);
  window.addEventListener("hashchange", captureToken);
  return () => {
    window.removeEventListener("popstate", captureToken);
    window.removeEventListener("hashchange", captureToken);
  };
}

/** 화면이 열리기 전에 받은 토큰. 링크가 아니면 `undefined`, 값이 비었으면 `""`다. */
export function getWaitingToken(): string | undefined {
  return waitingToken;
}

/** 기다리던 토큰은 화면이 가져갔으므로 버리고, 그 뒤에 여는 링크를 받는다. */
export function receiveResetLinks(onToken: (token: string) => void): () => void {
  waitingToken = undefined;
  listener = onToken;
  return () => {
    listener = undefined;
  };
}
