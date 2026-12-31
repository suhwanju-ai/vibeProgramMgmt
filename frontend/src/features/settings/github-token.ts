import { z } from "zod";

import { api } from "../../api/client";
import { requiredText } from "../auth/fields";
import type { GithubToken } from "../auth/session";

/** 입력 규칙은 API 계약 2.7, 문구는 UX 스펙 3.4 */
export const githubTokenSchema = z.object({
  token: requiredText("토큰을 입력해 주세요.").regex(
    /^[\x21-\x7E]{20,512}$/,
    "토큰 형식이 올바르지 않습니다. 공백 없이 전체를 붙여 넣어 주세요.",
  ),
});

export function saveGithubToken(input: { token: string }): Promise<GithubToken> {
  return api.put("/api/me/github-token", input);
}

export function allowBackgroundCheck(allow: boolean): Promise<GithubToken> {
  return api.patch("/api/me/github-token", { allow_background_check: allow });
}

export function deleteGithubToken(): Promise<void> {
  return api.delete("/api/me/github-token");
}
