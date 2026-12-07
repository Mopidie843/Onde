"""Clés API pour l'authentification Subsonic (CarPlay via Amperfy, et autres clients Subsonic).

Les clients Subsonic s'identifient avec un token md5(mot-de-passe + sel) : pour le vérifier, le serveur
doit retrouver le mot de passe. Onde ne garde jamais les mots de passe en clair (scrypt) : le mot de passe
Subsonic est donc gardé à part, chiffré (Fernet, clé dans `subsonic.key` du dossier de données), et rempli
au moment où le mot de passe est posé (inscription, changement dans les Réglages, mot de passe historique).
"""
from __future__ import annotations

import base64
import hashlib
import logging
import secrets

from . import config, db

log = logging.getLogger("loom.subsonic")


def _key() -> bytes:
    path = config.DATA_DIR / "subsonic.key"
    try:
        data = path.read_bytes()
        if len(data) >= 32:
            return data
    except OSError:
        pass
    data = secrets.token_bytes(32)
    try:
        config.DATA_DIR.mkdir(parents=True, exist_ok=True)
        path.write_bytes(data)
        path.chmod(0o600)
    except OSError as exc:
        log.warning("subsonic : clé impossible à écrire (%s)", exc)
    return data


def _fernet():
    from cryptography.fernet import Fernet
    return Fernet(base64.urlsafe_b64encode(hashlib.sha256(_key()).digest()))


def _meta_key(uid: int) -> str:
    return f"subsonic:pw:{uid}"


def remember(uid: int, plain: str) -> None:
    """Garde le mot de passe (chiffré) d'un profil, pour vérifier les tokens Subsonic."""
    if not plain:
        return
    try:
        blob = _fernet().encrypt(plain.encode("utf-8")).decode("ascii")
    except Exception:
        log.warning("subsonic : chiffrement impossible")
        return
    try:
        db.x("INSERT OR REPLACE INTO meta(k, v) VALUES(?,?)", _meta_key(uid), blob)
    except Exception as exc:
        log.warning("subsonic : sauvegarde impossible (%s)", exc)


def recall(uid: int) -> str | None:
    row = db.q1("SELECT v FROM meta WHERE k=?", _meta_key(uid))
    if not row:
        return None
    try:
        return _fernet().decrypt(row["v"].encode("ascii")).decode("utf-8")
    except Exception:
        return None


def forget(uid: int) -> None:
    try:
        db.x("DELETE FROM meta WHERE k=?", _meta_key(uid))
    except Exception:
        pass
