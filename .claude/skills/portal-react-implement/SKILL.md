---
name: portal-react-implement
description: 포털 화면(React, TypeScript, Vite, TanStack Query, React Hook Form, Zod, Tailwind) 구현 규칙. 페이지, 컴포넌트, 훅, 양식, 목록·상세·관리자 화면을 만들거나 고칠 때 반드시 사용. UX 스펙이 승인되지 않았으면 코드를 쓰지 않는다.
---

# 화면 구현

## 시작 조건
`_workspace/02_ui-ux-reviewer_ux-spec_s{N}.md`가 `승인 상태: approved`이고 API 계약 파일이 있어야 한다. 화면 흐름은 구현 후에 뒤집기 비싸다. 없으면 멈추고 보고한다.

## 기준
- 경로와 접근 권한은 PRD 6장, 구현 방식은 TRD 10장.
- `program-portal-mockup.html`은 모양 참고용이다. 문서와 다르면 문서를 따른다: 자동 정리 한도는 **하루** 기준, "초안 저장"·통계 카드·"운영 로그"·이름/이메일 수정은 만들지 않는다.
- CSP가 `default-src 'self'`이므로 글꼴과 자산은 외부 CDN 없이 직접 서빙한다.
- Markdown은 `SafeMarkdown` 하나로만 표시한다.
- 경로 보호는 편의 기능이다. 권한 판단은 서버가 한다.
- 화면 언어는 한국어, 너비 360px부터, 키보드만으로 사용 가능, 양식 오류는 입력란에 연결, 작업 상태는 `aria-live`.
- 계약에 없는 필드를 가정하지 않는다. 필요하면 계약 변경을 요청한다.

## 확인
`tsc --noEmit`, `vitest run`을 실행하고 결과를 산출물에 적는다.
