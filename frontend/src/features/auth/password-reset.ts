import { z } from "zod";

import { api } from "../../api/client";
import { emailField, newPasswordField } from "./fields";

export const resetRequestSchema = z.object({ email: emailField });
export const newPasswordSchema = z.object({ password: newPasswordField });

/** `delivery`는 서버의 메일 설정만 나타낸다. 가입 여부와 관계없다. */
export interface ResetRequested {
  delivery: "email" | "admin";
  message: string;
}

export function requestReset(input: { email: string }): Promise<ResetRequested> {
  return api.post("/api/auth/password-reset", input);
}

export function confirmReset(input: { token: string; password: string }): Promise<void> {
  return api.post("/api/auth/password-reset/confirm", input);
}
