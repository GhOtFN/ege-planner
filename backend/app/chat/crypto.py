
from cryptography.fernet import Fernet, InvalidToken


def new_encryption_key() -> str:
    return Fernet.generate_key().decode()


def encrypt_text(key: str, text: str) -> str:
    if not text:
        return ""
    try:
        return Fernet(key.encode()).encrypt(text.encode("utf-8")).decode()
    except Exception:
        # Не роняем чат из-за повреждённого ключа.
        return text


def decrypt_text(key: str, token: str) -> str:
    if not token:
        return ""
    try:
        return Fernet(key.encode()).decrypt(token.encode()).decode("utf-8")
    except (InvalidToken, ValueError, TypeError):
        # Старые сообщения/повреждённый ключ — показываем как есть.
        return token
    except Exception:
        return token
