---
name: portal-deploy
description: 포털의 Dockerfile, Docker Compose, Caddy, 환경 변수, 백업·복원 스크립트, 설치 README를 만들거나 고칠 때 반드시 사용. "배포", "백업", "복원", "Compose" 요청이 해당한다. 실제 서버 배포는 사용자 승인 없이 실행하지 않는다.
---

# 배포와 운영

TRD 12장이 기준이다. 결과는 `deploy/`, `.env.example`, `README.md`.

- MariaDB 포트는 열지 않는다. 컨테이너는 일반 사용자로 실행한다.
- DB 비밀번호를 명령 인자로 넘기지 않는다. 프로세스 목록에 보인다.
- `ENCRYPTION_KEYS`는 백업에 넣지 않고 따로 보관하라고 README에 적는다.
- 셸 스크립트는 LF 줄바꿈(`.gitattributes`). Windows에서 만들면 컨테이너에서 실행이 실패할 수 있다.
- 복원 시험은 새 볼륨에서 하고 목록과 파일 다운로드, `verify-files`를 확인한다.
- 운영 장소(Q-3)가 정해지지 않았으면 도메인과 인증서는 설정값으로 남기고 이슈에 `blocked` 사유를 보고한다.
