# 전체 흐름 시험 (Playwright)

빌드한 화면을 백엔드가 제공하는 상태로 360px과 1280px에서 실행한다. Node 24와 uv가 필요하고, Windows에서는 MariaDB 프로그램도 필요하다.

```bash
# 저장소 루트에서 한 번
powershell -ExecutionPolicy Bypass -File deploy/dev-db.ps1 start   # Ubuntu: deploy/dev-db.sh start. 설명: backend/README.md
cd backend && uv sync && cd ../frontend && npm ci
npx playwright install chromium

# frontend/에서 실행할 때마다. 화면을 빌드한 뒤 시험한다.
npm run test:e2e
```

- 직접 준비할 계정이나 `.env`는 없다. `server.py`가 개발용 MariaDB에 `portal_e2e_<포트>` 데이터베이스를 **지우고 새로** 만들고, `member.setup.ts`가 회원을 가입시켜 승인한다. 비밀번호와 암호화 키는 실행할 때마다 새로 만든다.
- 시험이 끝나도 데이터베이스는 남고 같은 포트의 다음 실행이 지운다. 서버의 `DATA_DIR`은 임시 폴더다.
- 실제 GitHub와 ModelDock을 부르지 않는다. GitHub는 `server.py`의 가짜 서버가 저장소 이름에 든 말(`missing`, `private`, `restricted`, `turning`, `bare`, `throttled`, `tricky`, 끝의 `-old`)에 따라 답하고, 받은 요청과 DB에 저장된 행을 알려 주며(포트는 `E2E_PORT`+10000), ModelDock은 시험이 띄운 가짜 서버를 설정에 넣는다.
- 저장소 변경 확인은 저절로 돌지 않는다. 가짜 서버의 `POST /__commit`으로 새 커밋을 만들고 `POST /__check`로 고른 프로그램만 확인한다. 기록은 `/__checks/<프로그램 ID>`에 있다. 토큰 없는 요청의 시간당 한도는 여기서 풀어 둔다.
- 웹사이트 접속 점검도 저절로 돌지 않는다. `POST /__site_check`로 고른 프로그램만 `times`번 점검한다(3번 이어서 실패해야 장애다). 실제 DNS와 사이트를 부르지 않고 주소의 이름에 든 말로 답한다: `status-숫자`, `intranet`(사내 주소), `forbidden`(허용할 수 없는 주소), `nodns`, 나머지는 200.
- 시험하는 서버가 이 컴퓨터 밖으로 연결하려 하면 막고 `/__outside`와 출력(`E2E OUTSIDE`)에 남긴다.
- 로그인은 한 주소에서 15분에 100번뿐이다. 다른 회원이 필요하면 같은 가짜 서버의 `POST /__members`로 회원과 세션을 함께 만든다. `POST /__mail`은 메일 서버 설정을 켜고 끈다. 끝나면 되돌린다.
- 하나만 실행: `npx playwright test --project=360px` (빌드는 따로 한다)
- 동시에 두 번 실행: 한 번만 빌드하고 `E2E_PORT`를 다르게 해 `npx playwright test`를 실행한다. 데이터베이스와 `test-results/<포트>`가 나뉜다. `npm run test:e2e`는 함께 쓰는 `dist/`를 다시 만들므로 동시에 쓰지 않는다.
- 설정: `E2E_PORT`(기본 8099), `E2E_CHANNEL=chrome`(Chromium 대신 설치된 Chrome), `TEST_DB_HOST`, `TEST_DB_PORT`, `TEST_DB_ROOT_PASSWORD`(백엔드 시험과 같음)
