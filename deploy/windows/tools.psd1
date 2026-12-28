# 서버에 받는 프로그램의 버전과 SHA-256. 보안 수정을 받으려면 여기를 올리고 update.ps1을 실행한다.
# mariadb는 예외다. update.ps1이 바꾸지 않고, 올린 뒤에는 이전 버전의 데이터로 다시 설치할 수 없다.
# 해시는 각 배포처가 공개한 값이다(GitHub 릴리스, nodejs.org의 SHASUMS256.txt, MariaDB 다운로드 API).
@{
    # uv가 받아 설치하고 해시도 uv가 확인한다.
    Python    = '3.14.11'
    Downloads = @{
        uv      = @{
            Version = '0.14.0'
            Url     = 'https://github.com/astral-sh/uv/releases/download/0.14.0/uv-x86_64-pc-windows-msvc.zip'
            Sha256  = '4599e5fcab7f4eb1c1524c2ead0a95f825971b5d32015cdc22477193b4b7e27f'
        }
        node    = @{
            Version = '26.15.1'
            Url     = 'https://nodejs.org/dist/v26.15.1/node-v26.15.1-win-x64.zip'
            Sha256  = 'd2547f11d5f9b9d227c73ae32ce7c47ea9acfdf1fe77421268909c5e0c37de1e'
        }
        caddy   = @{
            Version = '2.11.9'
            Url     = 'https://github.com/caddyserver/caddy/releases/download/v2.11.9/caddy_2.11.9_windows_amd64.zip'
            Sha256  = 'ad93112d335ee687100c4c9f11bced16ca590377976b7fe7883882b9e797e472'
        }
        winsw   = @{
            Version = '2.15.0'
            Url     = 'https://github.com/winsw/winsw/releases/download/v2.15.0/WinSW-x64.exe'
            Sha256  = '224bc2a25e9a7897cd465fa77e1e042d8fe317e48ab45c6f8ae1f15452f8f99a'
        }
        mariadb = @{
            Version = '12.3.4'
            Url     = 'https://downloads.mariadb.org/rest-api/mariadb/12.3.4/mariadb-12.3.4-winx64.zip'
            Sha256  = '178020ae8ff7d0caf77b5a3ad7e33e574e13001352d31b02503f97224e4b1f77'
        }
    }
}
