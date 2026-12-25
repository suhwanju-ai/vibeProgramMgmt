import { z } from "zod";

/** 서버와 같은 방법으로 센다(API 계약 2.1). */
export const countCharacters = (value: string) => [...value.normalize("NFC")].length;

/** 앞뒤 공백을 없애고 NFC로 맞춘 필수 문자열 */
export const requiredText = (emptyMessage: string) =>
  z.string().trim().normalize("NFC").min(1, { error: emptyMessage, abort: true });

export const maxCharacters = (limit: number) =>
  z.refine<string>((value) => countCharacters(value) <= limit, {
    error: `${limit.toLocaleString("ko-KR")}자까지 입력할 수 있습니다.`,
    abort: true,
  });

/** 입력 규칙은 API 계약 2.7, 문구는 UX 스펙 3.4 */
export const emailField = requiredText("이메일을 입력해 주세요.")
  .check(maxCharacters(254))
  .regex(/^[^\s@]+@[^\s@]+\.[^\s@]+$/, "이메일 형식이 올바르지 않습니다.");

/** 공백도 비밀번호이므로 입력한 그대로 보낸다. */
export const requiredPassword = z
  .string()
  .min(1, { error: "비밀번호를 입력해 주세요.", abort: true });

/** 가입과 재설정에서 정하는 비밀번호 */
export const newPasswordField = requiredPassword
  .refine((value) => countCharacters(value) >= 10, {
    error: "10자 이상 입력해 주세요.",
    abort: true,
  })
  .check(maxCharacters(128));

export const NEW_PASSWORD_HELP = "10자 이상. 띄어쓰기도 비밀번호에 포함됩니다.";
