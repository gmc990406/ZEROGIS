"""Portable encrypted ZEROGIS project container (.zgis).

The passphrase never enters project JSON or persistent configuration. The caller
holds only a derived key until the session closes. All bytes after the fixed
version header are AEAD-protected, including metadata and data source paths.
"""
from __future__ import annotations

from dataclasses import dataclass
import os
from cryptography.exceptions import InvalidTag
from cryptography.hazmat.primitives.ciphers.aead import AESGCM
from cryptography.hazmat.primitives.kdf.pbkdf2 import PBKDF2HMAC
from cryptography.hazmat.primitives import hashes

MAGIC = b"ZGIS\x00\x01\r\n"
SALT_SIZE = 16
NONCE_SIZE = 12
ITERATIONS = 600_000
MAX_PLAINTEXT = 2 * 1024 * 1024
MAX_CIPHER = MAX_PLAINTEXT + len(MAGIC) + SALT_SIZE + NONCE_SIZE + 16


class ZgisCryptoError(ValueError):
    """A generic authentication failure; never print sensitive input."""
    def __init__(self, code="PROJECT_DECRYPT_FAILED"):
        super().__init__(code)


@dataclass(frozen=True)
class ZgisSecret:
    salt: bytes
    key: bytes

    def __post_init__(self):
        if len(self.salt) != SALT_SIZE or len(self.key) != 32:
            raise ZgisCryptoError("PROJECT_KEY_UNAVAILABLE")


def _require_password(password):
    if not isinstance(password, str) or not 12 <= len(password) <= 256:
        raise ZgisCryptoError("PROJECT_PASSWORD_REQUIRED")
    if len(password.encode("utf-8")) > 1024 or any(ord(c) < 32 for c in password):
        raise ZgisCryptoError("PROJECT_PASSWORD_REQUIRED")
    return password


def _derive(password, salt):
    password = _require_password(password)
    kdf = PBKDF2HMAC(algorithm=hashes.SHA256(), length=32,
                     salt=salt, iterations=ITERATIONS)
    return kdf.derive(password.encode("utf-8"))


def new_secret(password):
    salt = os.urandom(SALT_SIZE)
    return ZgisSecret(salt, _derive(password, salt))


def seal(payload, secret):
    if not isinstance(secret, ZgisSecret):
        raise ZgisCryptoError("PROJECT_KEY_UNAVAILABLE")
    if not isinstance(payload, bytes) or len(payload) > MAX_PLAINTEXT:
        raise ZgisCryptoError("PROJECT_SCHEMA_INVALID")
    nonce = os.urandom(NONCE_SIZE)
    header = MAGIC + secret.salt + nonce
    return header + AESGCM(secret.key).encrypt(nonce, payload, header)


def unseal(container, password):
    if not isinstance(container, bytes) or not (
        len(MAGIC) + SALT_SIZE + NONCE_SIZE + 16 <= len(container) <= MAX_CIPHER
    ) or not container.startswith(MAGIC):
        raise ZgisCryptoError("PROJECT_ENCRYPTED_INVALID")
    offset = len(MAGIC)
    salt = container[offset:offset + SALT_SIZE]
    nonce = container[offset + SALT_SIZE:offset + SALT_SIZE + NONCE_SIZE]
    secret = ZgisSecret(salt, _derive(password, salt))
    header = container[:offset + SALT_SIZE + NONCE_SIZE]
    try:
        payload = AESGCM(secret.key).decrypt(nonce, container[len(header):], header)
    except (InvalidTag, ValueError) as exc:
        raise ZgisCryptoError("PROJECT_DECRYPT_FAILED") from exc
    if len(payload) > MAX_PLAINTEXT:
        raise ZgisCryptoError("PROJECT_ENCRYPTED_INVALID")
    return payload, secret


def verify(container, secret):
    if not isinstance(secret, ZgisSecret):
        raise ZgisCryptoError("PROJECT_KEY_UNAVAILABLE")
    if not container.startswith(MAGIC + secret.salt):
        raise ZgisCryptoError("PROJECT_SAVE_VALIDATION_FAILED")
    head_len = len(MAGIC) + SALT_SIZE + NONCE_SIZE
    try:
        return AESGCM(secret.key).decrypt(
            container[len(MAGIC) + SALT_SIZE:head_len],
            container[head_len:], container[:head_len])
    except (InvalidTag, ValueError) as exc:
        raise ZgisCryptoError("PROJECT_SAVE_VALIDATION_FAILED") from exc
