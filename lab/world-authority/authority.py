"""Single-host storage for the isolated recovery lab. No alternate data path."""
from contextlib import contextmanager
import json
import os
from pathlib import Path
import re
import sqlite3
import stat
import time
import uuid


class Denied(Exception):
    """The authenticated peer does not own this operation."""


class Conflict(Exception):
    """The requested transition does not match current storage state."""


class Unavailable(Exception):
    """The authority cannot make a reliable observation."""


SERVER = r"[a-z](?:[a-z0-9-]{0,38}[a-z0-9])?"
MAX_GENERATION = (1 << 63) - 1


def fields(record, names):
    if type(record) is not dict or record.keys() != set(names.split()):
        raise ValueError("invalid fields")


def identifier(value, pattern=r"\S{1,256}"):
    if type(value) is not str or not re.fullmatch(pattern, value):
        raise ValueError("invalid identifier")
    return value


def server_id(value):
    if value == "servers":
        raise ValueError("reserved name")
    return identifier(value, SERVER)


def fingerprint(value):
    return identifier(value, "[0-9a-f]{64}")


def generation(value):
    if type(value) is not int or not 0 < value <= MAX_GENERATION:
        raise ValueError("invalid generation")
    return value


def validate_writer(writer):
    fields(writer, "node_name node_uid pod_uid")
    for value in writer.values():
        identifier(value)


def validate_volume(volume):
    fields(volume, "statefulset_uid pvc_uid pv_uid driver handle")
    for value in volume.values():
        identifier(value)
    if volume["driver"] != "lab.astro.invalid":
        raise ValueError("only the isolated lab driver is supported")


def validate_request(body):
    fields(body, "attempt target expected_generation")
    generation(body["expected_generation"])
    validate_writer(body["target"])
    attempt = body["attempt"]
    fields(attempt, "id server_id volume previous previous_generation")
    parsed = uuid.UUID(identifier(attempt["id"]))
    if not parsed.int or str(parsed) != attempt["id"]:
        raise ValueError("invalid attempt")
    server_id(attempt["server_id"])
    validate_volume(attempt["volume"])
    validate_writer(attempt["previous"])
    generation(attempt["previous_generation"])


@contextmanager
def transaction(path, create=False):
    # Only the service account may access this directory, including SQL journals.
    path = Path(path).absolute()
    try:
        parent = path.parent.stat()
        if parent.st_uid != os.geteuid() or parent.st_mode & 0o077:
            raise Unavailable("use a private database directory")
        if create:
            os.close(os.open(path, os.O_CREAT | os.O_EXCL | os.O_WRONLY, 0o600))
        info = path.lstat()
        if (not stat.S_ISREG(info.st_mode) or info.st_nlink != 1
                or info.st_uid != os.geteuid() or info.st_mode & 0o077):
            raise Unavailable("unsafe database path")
        db = sqlite3.connect(path.as_uri() + "?mode=rw", uri=True, timeout=2,
                             isolation_level=None)
        try:
            db.row_factory = sqlite3.Row
            db.execute("PRAGMA synchronous=FULL")
            # Drain prior writes before checking or changing any authorization.
            db.execute("BEGIN IMMEDIATE")
            yield db
            db.commit()
        finally:
            db.close()  # also rolls back an uncommitted transition
    except FileExistsError:
        raise
    except sqlite3.IntegrityError as exc:
        raise Conflict("identity already registered") from exc
    except (OSError, sqlite3.Error) as exc:
        raise Unavailable("storage unavailable") from exc


def _enroll(db, data, used=False):
    fields(data, "server_id writer sha256")
    sid = server_id(data["server_id"])
    writer = data["writer"]
    validate_writer(writer)
    peer = fingerprint(data["sha256"])
    if (db.execute("SELECT 1 FROM provider WHERE controller=?", (peer,)).fetchone()
            or not db.execute("SELECT 1 FROM worlds WHERE server=?", (sid,)).fetchone()):
        raise Conflict()
    db.execute("INSERT INTO clients VALUES (?,?,?,?,?)",
               (peer, sid, writer["pod_uid"], json.dumps(writer), used))


def enroll(path, data):
    with transaction(path) as db:
        _enroll(db, data)


def initialize(path, config):
    fields(config, "authority controller_sha256 worlds")
    if type(config["worlds"]) is not list or not config["worlds"]:
        raise ValueError("worlds required")
    with transaction(path, create=True) as db:
        db.execute("CREATE TABLE provider (authority TEXT, controller TEXT, last_time INTEGER)")
        db.execute("INSERT INTO provider VALUES (?,?,0)",
                   (identifier(config["authority"]), fingerprint(config["controller_sha256"])))
        db.execute("""CREATE TABLE worlds (
            server TEXT PRIMARY KEY, sts TEXT UNIQUE, pvc TEXT UNIQUE,
            pv TEXT UNIQUE, handle TEXT UNIQUE, volume TEXT, writer TEXT,
            generation INTEGER, mounted INTEGER, attempt TEXT, effective INTEGER,
            content BLOB NOT NULL DEFAULT X'')""")
        db.execute("""CREATE TABLE clients (
            peer TEXT PRIMARY KEY, server TEXT, pod TEXT UNIQUE, writer TEXT, used INTEGER)""")
        db.execute("CREATE TABLE attempts (id TEXT PRIMARY KEY)")
        for item in config["worlds"]:
            fields(item, "server_id volume writer sha256")
            vol = item["volume"]
            validate_volume(vol)
            db.execute("""INSERT INTO worlds
                (server,sts,pvc,pv,handle,volume,writer,generation,mounted)
                VALUES (?,?,?,?,?,?,?,1,0)""",
                       (server_id(item["server_id"]), vol["statefulset_uid"], vol["pvc_uid"],
                        vol["pv_uid"], vol["handle"], json.dumps(vol), json.dumps(item["writer"])))
            _enroll(db, {k: v for k, v in item.items() if k != "volume"}, used=True)


def _current(db, sid):
    row = db.execute("SELECT * FROM worlds WHERE server=?", (server_id(sid),)).fetchone()
    if row is None:
        raise Conflict()
    return row


def _grant(db, sid, request, now):
    row = _current(db, sid)
    attempt = request["attempt"]
    target = request["target"]
    expected = request["expected_generation"]
    current = row["generation"]
    writer = json.loads(row["writer"])
    same_attempt = row["attempt"] and json.loads(row["attempt"]) == attempt
    if same_attempt and target == writer and current == expected + 1:
        return
    if current != expected or current == MAX_GENERATION:
        raise Conflict()
    previous = attempt["previous"]
    if not same_attempt:
        if (not row["mounted"] or attempt["server_id"] != sid
                or attempt["volume"] != json.loads(row["volume"])
                or previous != writer or attempt["previous_generation"] != current):
            raise Conflict()
        db.execute("INSERT INTO attempts VALUES (?)", (attempt["id"],))
    client = db.execute("SELECT * FROM clients WHERE server=? AND pod=?",
                        (sid, target["pod_uid"])).fetchone()
    if (not client or client["used"] or json.loads(client["writer"]) != target
            or any(previous[key] == value for key, value in target.items())):
        raise Conflict()
    db.execute("UPDATE clients SET used=1 WHERE peer=?", (client["peer"],))
    db.execute("""UPDATE worlds SET writer=?, generation=generation+1, mounted=0,
                  attempt=?, effective=? WHERE server=?""",
               (json.dumps(target), json.dumps(attempt), now, sid))


class Store:
    def __init__(self, path, clock=time.time):
        self.path = path
        self.clock = clock

    def _observe(self, db):
        provider = db.execute("SELECT * FROM provider").fetchone()
        now = int(self.clock())
        if not provider or now <= 0 or now < provider["last_time"]:
            raise Unavailable("unreliable time")
        db.execute("UPDATE provider SET last_time=?", (now,))
        return provider, now

    def recovery(self, peer, sid, request=None):
        with transaction(self.path) as db:
            provider, now = self._observe(db)
            if peer != provider["controller"]:
                raise Denied()
            if request is not None:
                validate_request(request)
                _grant(db, sid, request, now)
            row = _current(db, sid)
            writer = json.loads(row["writer"])
            gen = row["generation"]
            mount = evidence = None
            if row["mounted"]:
                mount = dict(volume=json.loads(row["volume"]), writer=writer, generation=gen)
            if row["attempt"]:
                grant = dict(generation=gen, target=writer, effective_at=row["effective"])
                evidence = dict(authority=provider["authority"], attempt=json.loads(row["attempt"]),
                                grant=grant, observed_at=now)
            return dict(observed_at=now, evidence=evidence, mount=mount)

    def world(self, peer, sid, gen, method, body=b""):
        with transaction(self.path) as db:
            self._observe(db)
            row = _current(db, sid)
            client = db.execute("SELECT writer FROM clients WHERE peer=? AND server=?",
                                (peer, sid)).fetchone()
            if not client or json.loads(client["writer"]) != json.loads(row["writer"]):
                raise Denied()
            if generation(gen) != row["generation"]:
                raise Conflict()
            if method == "POST":
                db.execute("UPDATE worlds SET mounted=1 WHERE server=?", (sid,))
            elif not row["mounted"]:
                raise Conflict()
            elif method == "GET":
                return row["content"]
            elif method == "PUT":
                db.execute("UPDATE worlds SET content=? WHERE server=?", (body, sid))
            else:
                raise ValueError("unknown storage operation")
