"""해시, 세션, Origin 검사, 암호화, 횟수 제한 (TRD 6장)."""

import threading

from argon2 import PasswordHasher

# 해시와 검증은 한 번에 메모리를 64MiB 쓰므로 함께 실행하는 수를 제한한다. 넘는 요청은 기다린다.
# 로그인의 검증(#3)도 이 자리를 함께 쓴다.
MAX_CONCURRENT_HASHES = 4
_hash_slots = threading.BoundedSemaphore(MAX_CONCURRENT_HASHES)

_password_hasher = PasswordHasher()  # 기본값은 Argon2id


def hash_password(password: str) -> str:
    """일부러 느리고, 자리가 날 때까지 기다린다. DB 연결을 잡기 전에 부른다."""
    with _hash_slots:
        return _password_hasher.hash(password)
