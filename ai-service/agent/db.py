"""Read-only MongoDB access for the agent's tools."""

import os
from typing import Optional

from bson import ObjectId
from bson.errors import InvalidId
from pymongo import MongoClient
from pymongo.database import Database

_client: Optional[MongoClient] = None


class AgentNotConfigured(RuntimeError):
    """MONGODB_URI is missing, so the agent cannot read any data."""


def get_db() -> Database:
    global _client

    uri = os.getenv("MONGODB_URI", "").strip()
    if not uri:
        raise AgentNotConfigured("MONGODB_URI is not set for the ai-service")

    if _client is None:
        _client = MongoClient(
            uri,
            tz_aware=True,
            serverSelectionTimeoutMS=5000,
            appname="autoresolve-agent",
        )

    # Same database Mongoose uses: the one in the URI, else "test"
    name = os.getenv("MONGODB_DB", "").strip()
    if name:
        return _client[name]
    return _client.get_default_database(default="test")


def to_object_id(value) -> Optional[ObjectId]:
    if isinstance(value, ObjectId):
        return value
    try:
        return ObjectId(str(value))
    except (InvalidId, TypeError):
        return None
