import { z } from "zod";

import { api } from "../../api/client";
import { emailField, maxCharacters, requiredPassword } from "./fields";
import type { Me } from "./session";

export const loginSchema = z.object({
  email: emailField,
  // 새 비밀번호의 10자 규칙은 검사하지 않는다.
  password: requiredPassword.check(maxCharacters(128)),
});

export type LoginInput = z.output<typeof loginSchema>;

/** 응답 본문은 `GET /api/me`와 같다. */
export function login(input: LoginInput): Promise<Me> {
  return api.post("/api/auth/login", input);
}
