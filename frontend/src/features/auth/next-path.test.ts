import { expect, it } from "vitest";

import { loginPath, safeNextPath } from "./next-path";

it.each([
  ["/my/settings", "/my/settings"],
  ["/?q=%ED%8F%AC&page=2#top", "/?q=%ED%8F%AC&page=2#top"],
  [`${window.location.origin}/my/settings`, "/my/settings"],
])("같은 출처의 %s는 받는다", (next, expected) => {
  expect(safeNextPath(next)).toBe(expected);
});

it.each([
  null,
  "",
  "https://evil.example/",
  "//evil.example",
  "/\\evil.example",
  "\\\\evil.example",
  "/\t/evil.example",
  " //evil.example",
  "/.//evil.example",
  "/a/..//evil.example",
  "/%2e//evil.example",
  "https:evil.example//x",
  "javascript:alert(1)",
  "data:text/html,x",
  `blob:${window.location.origin}/x`,
  `${window.location.origin}@evil.example/`,
  `${window.location.origin}.evil.example/`,
  "https://[",
  "/login",
  "/login/",
  "/LOGIN?next=/",
  "/signup#x",
])("%j는 홈으로 보낸다", (next) => {
  const result = safeNextPath(next);
  expect(new URL(result, window.location.origin).origin).toBe(window.location.origin);
  expect(result).toBe("/");
});

it("loginPath는 # 뒤를 넣지 않고 safeNextPath로 되돌릴 수 있다", () => {
  const path = loginPath({ pathname: "/my/settings", search: "?a=1&b=2" });
  expect(path).toBe("/login?next=%2Fmy%2Fsettings%3Fa%3D1%26b%3D2");
  expect(safeNextPath(new URL(path, window.location.origin).searchParams.get("next"))).toBe(
    "/my/settings?a=1&b=2",
  );
});
