# #91 인증서 없이 http로 쓰는 선택 (feat/91-plain-http)

## 만든 것과 바꾼 것

- `install.sh http://<주소>:<포트> --plain-http`. `portal.env`에는 새 이름을 만들지 않고 `CADDY_TLS=off`로 남는다. `PUBLIC_ORIGIN=http://...`와 `CADDY_TLS=off`가 **둘 다** 있어야 하고, 하나만 있으면 스크립트와 앱이 모두 거절한다.
- `deploy/ubuntu/Caddyfile.http`(새로): 인증서, HSTS, 넘겨주기가 없고 그 포트만 연다. Windows와 함께 쓰는 `Caddyfile`은 그대로다.
- `app.serve`가 이때만 `COOKIE_SECURE=false`로 정한다. `/docs`는 계속 닫혀 있다. 쿠키 이름은 `portal-session`이다. 쿠키는 포트를 구분하지 않아 `session`이면 같은 IP의 다른 서비스(Flask의 기본 이름)와 서로 덮어쓴다.
- 화면의 복사 버튼 둘(재설정 링크, SHA-256): http에서는 `navigator.clipboard`가 없어 사라졌다. 이전 방식(`execCommand`)으로 복사한다. 두 방법이 모두 없을 때만 숨긴다. UX 스펙 s2와 s4의 'HTTPS가 아니면 숨긴다'와 다르다.
- `verify.sh`는 http면 HSTS가 없는지 보고 암호화되지 않는다고 적는다. `update.sh`, `service.sh`, 방화벽 프로필도 이 값을 따른다.
- README 2번(새 설치, 바꾸기, 되돌리기), PRD 11장, TRD, `.env.example`, `documents/`의 셋을 맞췄다. `docs-portal.html`은 만들어지는 파일이라 고치지 않았다.

## portal.env에서 사라진 두 줄

원인을 찾지 못했다. `CADDY_HTTP`와 `DB_EXTERNAL`은 각각 `.env.example`과 `install.sh`에 같은 커밋으로 들어가, 어느 커밋으로 설치해도 함께 적힌다. 시험 설치에서도 적혔다. 다만 `install.sh`는 `.env.example`에 없는 이름을 조용히 버렸으므로, 예시 파일만 옛것이면 같은 결과가 된다. 실제로 그랬는지는 확인할 수 없다.

- 이제 예시에 없는 이름도 끝에 적는다.
- `DB_EXTERNAL`도 `my.cnf`도 없으면 전용 DB로 짐작하지 않고, 더할 줄을 알리며 멈춘다.

## 확인한 것

#87의 시험 서버(Ubuntu 20.04.6, MariaDB 11.4.7, 80을 쓰는 nginx)에서 했다. 포털의 주소는 시험 서버에 없는 IP이고 앞에서 포트를 넘겨준다(공인 IP가 공유기에 있는 것과 같다).

| 확인 | 결과 |
|---|---|
| 선택 없이 새 버전으로 업데이트 | `Caddyfile`, `caddy.env`, systemd 단위가 전과 같음. verify 16 통과, 0 실패 |
| 두 줄이 없는 `portal.env`, 주소만 http, `off`만 적고 `restart` | 모두 멈추고 쓰던 https 포털은 그대로 |
| https → http로 바꾸고 `verify --test-restart`, `service.sh status`, `restart` | 19 통과, 0 실패. Caddy는 8443만 들음 |
| http → https로 되돌리기 | 처음과 같은 설정. verify 0 실패 |
| `--plain-http` 새 설치, 데이터를 남긴 재설치, 틀린 선택 7가지 | 통과 |
| `ufw`를 켠 뒤 업데이트, 시험 서버 재부팅 | 8443만 열림. 부팅 뒤 18 통과, 0 실패 |
| Windows의 실제 Chrome 159에서 http로 로그인, 다른 화면으로 이동, 브라우저를 껐다 켜기, 링크 복사, 로그아웃 | 통과. 다른 서비스의 `session` 쿠키가 있어도 로그인됨 |
| 백엔드 전체 시험(시험 서버, MariaDB 11.4.7) | 2199 통과, 20 건너뜀, 1 실패. 실패는 시험용 사본의 `.timer` 실행 비트이며 고친 뒤 관련 파일 7개는 통과. 전체는 다시 돌리지 않음 |
| 화면 시험 1030개, 타입 검사, `shellcheck -x`, ruff, mypy | 통과 |

## 확인하지 못한 것

- 실제 서버와 그 앞의 방화벽. 사용자가 로그인해 본다.
- 전용 MariaDB와 `--plain-http`를 함께 쓴 설치, 24.04, Chrome 밖의 브라우저, Playwright 전체 시험.
- http에서 설치 파일을 받을 때 브라우저가 내는 경고.
