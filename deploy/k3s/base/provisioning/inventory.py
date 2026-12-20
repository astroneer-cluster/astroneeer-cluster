"""Shared admission and bootstrap rules for preallocated ingress."""

import copy
import hashlib
import json
import re
import uuid
from ipaddress import IPv4Address

BINDING = ("id", "ipv4", "port", "listenerPort", "gameServicePort", "advertisedIpv4")
V2 = ("id", "ingress", "tunnelId", "originService", "originServicePort", "ipv4", "port",
      "listenerPort", "gameServicePort", "gamePodPort", "advertisedIpv4", "advertisedPort")
INVENTORY = "astro-route-reservations"


def require(condition):
    if not condition:
        raise ValueError("invalid or conflicting resource binding")


def parse(text):
    def unique(fields):
        value = dict(fields)
        require(len(value) == len(fields))
        return value
    return json.loads(text, object_pairs_hook=unique)


def identifier(value):
    require(isinstance(value, str) and value != "servers")
    require(re.fullmatch("[a-z]([-a-z0-9]{0,38}[a-z0-9])?", value))


def validate(pool):
    require(set(pool) == {"version", "slots"} and isinstance(pool["slots"], list))
    version = pool["version"]
    require(type(version) is int and version in (1, 2))
    seen = set()

    def record(key, item):
        require((key, item) not in seen)
        seen.add((key, item))

    for slot in pool["slots"]:
        expected = set(BINDING if version == 1 else V2)
        if version == 2 and slot["ingress"] == "direct":
            expected.remove("tunnelId")
        require(set(slot) - {"owner"} == expected)
        identifier(slot["id"])
        record("id", slot["id"])
        ip = IPv4Address(slot["ipv4"])
        require(str(ip) == slot["ipv4"] == slot["advertisedIpv4"])
        for field in expected:
            if field == "port" or field.endswith("Port"):
                require(type(slot[field]) is int and 1 <= slot[field] <= 65535)
        record("public", (str(ip), slot["port"]))
        record("listener", slot["listenerPort"])
        if version == 1:
            require(slot["port"] == 8777)
        else:
            require(not ip.is_unspecified and not ip.is_multicast and int(ip) != 0xffffffff)
            require(slot["port"] == slot["advertisedPort"] == slot["gamePodPort"])
            require(re.fullmatch("[a-z]([-a-z0-9]{0,61}[a-z0-9])?", slot["originService"]))
            record("origin", (slot["originService"], slot["originServicePort"]))
            if slot["ingress"] == "playit":
                tunnel = uuid.UUID(slot["tunnelId"])
                require(tunnel.int and str(tunnel) == slot["tunnelId"])
                record("tunnel", str(tunnel))
                require(slot["port"] == slot["gameServicePort"] == slot["listenerPort"]
                        == slot["originServicePort"])
            else:
                require(slot["ingress"] == "direct" and slot["port"] == 8777)
        if "owner" in slot:
            owner = slot["owner"]
            identifier(owner["serverId"])
            record("server", owner["serverId"])
            if owner["kind"] == "registration":
                require(set(owner) == {"kind", "serverId", "uid"})
                require(re.fullmatch(r"[^\r\n]+", owner["uid"]))
                record("uid", owner["uid"])
            else:
                require(owner["kind"] == "legacy" and set(owner) == {"kind", "serverId"})
                if slot.get("ingress") != "playit":
                    require(slot["gameServicePort"] == 8777)


def revision(slot):
    owner = slot["owner"]
    version, keys = ("v2", V2) if "ingress" in slot else ("v1", BINDING)
    fields = [version, owner["uid"], owner["serverId"], *(str(slot.get(k, "")) for k in keys)]
    return "sha256:" + hashlib.sha256("\n".join(fields).encode()).hexdigest()


def owned(pool, registration):
    validate(pool)
    meta, status = registration["metadata"], registration["status"]
    require(meta["namespace"] == "astro-servers")
    require(not meta.get("deletionTimestamp") and meta["name"] == registration["spec"]["serverId"])
    owner = {"kind": "registration", "serverId": meta["name"], "uid": meta["uid"]}
    slot, = (s for s in pool["slots"] if s.get("owner") == owner)
    require(pool["version"] == 1 or slot["ingress"] == "playit")
    require(revision(slot) == status["routeRevision"])
    require(status["endpoint"] == {"ipv4": slot["ipv4"], "port": slot["port"]})
    return slot


def merge(current, desired, registry):
    """Preserve all live slots. Only append slots from a reviewed installation."""
    validate(desired)
    result = copy.deepcopy(desired)
    target = {s["id"]: s for s in result["slots"]}
    for slot in target.values():
        require(slot.get("owner", {}).get("kind") != "registration")
    if current is not None:
        validate(current)
        require(current["version"] <= desired["version"])
        for slot in current["slots"]:
            require(slot["id"] in target)
            other = target[slot["id"]]
            if current["version"] < desired["version"]:
                require(other["ingress"] == "direct")
                require(slot.get("owner", {}).get("kind") != "registration")
            for field, value in slot.items():
                if field == "owner" and value["kind"] == "registration":
                    require("owner" not in other)
                    other["owner"] = value
                else:
                    require(other.get(field) == value)
            require(slot.get("owner") == other.get("owner"))
    validate(result)
    legacy = {s["owner"]["serverId"]: s for s in target.values()
              if s.get("owner", {}).get("kind") == "legacy"}
    require(len(legacy) == len(registry["servers"]))
    require(set(legacy) == {entry["server_id"] for entry in registry["servers"]})
    for entry in registry["servers"]:
        slot = legacy[entry["server_id"]]
        require(entry["endpoint"] == f'{slot["ipv4"]}:{slot["port"]}')
        require(entry["listener_port"] == slot["listenerPort"])
        require(entry.get("game_service_port", 8777) == slot["gameServicePort"])
    return result
