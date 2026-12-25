import { z } from "zod";

import { api } from "../../api/client";
import { emailField, maxCharacters, newPasswordField, requiredText } from "./fields";

export const signupSchema = z.object({
  name: requiredText("이름을 입력해 주세요.").check(maxCharacters(50)),
  email: emailField,
  password: newPasswordField,
});

export type SignupInput = z.output<typeof signupSchema>;

export function signup(input: SignupInput): Promise<{ message: string }> {
  return api.post("/api/auth/signup", input);
}
