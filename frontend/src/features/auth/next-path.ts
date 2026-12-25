import { matchPath, type Path } from "react-router";

/** 로그인한 뒤 돌아올 경로를 담은 로그인 주소. `#` 뒤는 비밀 값일 수 있어 넣지 않는다. */
export function loginPath({ pathname, search }: Pick<Path, "pathname" | "search">): string {
  return `/login?next=${encodeURIComponent(pathname + search)}`;
}

/** 로그인한 뒤 갈 곳. 같은 출처의 경로만 받고 나머지는 모두 `/`로 보낸다(UX 스펙 1장). */
export function safeNextPath(next: string | null): string {
  if (!next) return "/";

  let url: URL;
  try {
    url = new URL(next, window.location.origin);
  } catch {
    return "/";
  }
  const { origin, pathname, search, hash } = url;
  if (origin !== window.location.origin) return "/";
  // `/.//evil.example`처럼 출처는 같아도 경로가 `//`로 시작하면 다른 사이트 주소로 읽힌다.
  // `blob:` 주소는 출처가 같아도 경로가 `/`로 시작하지 않는다.
  if (!/^\/(?!\/)/.test(pathname)) return "/";
  if (matchPath("/login", pathname) || matchPath("/signup", pathname)) return "/";
  return pathname + search + hash;
}
