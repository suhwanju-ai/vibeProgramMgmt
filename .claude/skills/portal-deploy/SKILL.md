---
name: portal-deploy
description: 포털의 Windows 서버 설치 스크립트, 서비스 등록, Caddy, 환경 변수, 백업·복원 스크립트, 설치 README를 만들거나 고칠 때 반드시 사용. "배포", "설치", "백업", "복원" 요청이 해당한다. Docker는 쓰지 않는다. 실제 서버 배포는 사용자 승인 없이 실행하지 않는다.
---

# 배포와 운영

TRD 12장이 기준이다. 결과는 `deploy/windows/`, `.env.example`, `README.md`.

- Docker를 쓰지 않는다. Windows 서버에 MariaDB, 앱, Caddy를 서비스로 직접 설치한다.
- MariaDB와 앱은 `127.0.0.1`에서만 듣는다. 서비스는 권한이 낮은 계정으로 실행한다.
- 스크립트는 Windows PowerShell 5.1에서 돌아야 한다.
- DB 비밀번호를 명령 인자로 넘기지 않는다. 프로세스 목록에 보인다.
- `ENCRYPTION_KEYS`는 백업에 넣지 않고 따로 보관하라고 README에 적는다.
- 복원 시험은 빈 DB 인스턴스와 빈 데이터 폴더에서 하고 목록과 파일 다운로드, `verify-files`를 확인한다.
- 개발·시험 DB는 3399의 전용 인스턴스다. 이 컴퓨터의 MariaDB 서비스(3306)와 그 데이터는 건드리지 않는다.
- 운영 장소(Q-3)가 정해지지 않았으면 도메인과 인증서는 설정값으로 남기고 이슈에 `blocked` 사유를 보고한다.
