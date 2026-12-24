"""Authentication service - token hashing, verification, and creation"""

import hashlib
import secrets
from datetime import datetime, timedelta

from twiggy_api.models import AccessToken

TOKEN_EXPIRY_DAYS = 7


def hash_token(token: str) -> str:
    """SHA-256 hash a token for storage"""
    return hashlib.sha256(token.encode()).hexdigest()


def generate_token() -> str:
    """Generate a random 32-byte hex token"""
    return secrets.token_hex(32)


def create_access_token(user_id: str) -> str:
    """Create and store an access token for a user, return the plaintext token"""
    token = generate_token()
    token_hash = hash_token(token)
    expires_at = datetime.utcnow() + timedelta(days=TOKEN_EXPIRY_DAYS)

    AccessToken.objects.create(
        id=secrets_uuid(),
        token_hash=token_hash,
        user_id=user_id,
        expires_at=expires_at,
    )

    return token


def verify_token(token: str):
    """Verify a bearer token and return the user_id if valid, None otherwise"""
    from django.utils import timezone

    token_hash = hash_token(token)

    try:
        access_token = AccessToken.objects.select_related("user").get(
            token_hash=token_hash, expires_at__gt=timezone.now()
        )
        return str(access_token.user_id)
    except AccessToken.DoesNotExist:
        return None


def revoke_token(token: str) -> None:
    """Revoke an access token by its hash"""
    token_hash = hash_token(token)
    AccessToken.objects.filter(token_hash=token_hash).delete()


def secrets_uuid():
    """Generate a UUID4 string"""
    import uuid
    return str(uuid.uuid4())
