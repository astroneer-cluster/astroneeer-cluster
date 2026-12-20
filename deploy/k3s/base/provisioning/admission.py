"""Fail closed on unapproved API templates, slot ownership changes and dynamic scale."""

import json
import os
import re
import ssl
import urllib.request
from datetime import datetime, timezone
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from ipaddress import IPv4Address
from pathlib import Path

import inventory
from inventory import require

ROOT = Path("/etc/astro-provisioning")
SERVICE_ACCOUNT = Path("/var/run/secrets/kubernetes.io/serviceaccount")
API = "system:serviceaccount:astro-router:astro-api"
ISSUER = "system:serviceaccount:astro-router:astro-checker-issuer"
CONTROL = "system:serviceaccount:astro-router:astro-router-control"
CR_PATH = "/apis/games.astroneer-cluster.github.io/v1alpha1/namespaces/astro-servers/astroneerservers/"
CORE_PATH = "/api/v1/namespaces/astro-servers/configmaps/"
WORKLOAD_PATH = "/apis/apps/v1/namespaces/astro-servers/statefulsets/"


def get(path):
    ca = ssl.create_default_context(cafile=SERVICE_ACCOUNT / "ca.crt")
    token = (SERVICE_ACCOUNT / "token").read_text().strip()
    host = os.environ["KUBERNETES_SERVICE_HOST"]
    request = urllib.request.Request("https://" + host + ":443" + path,
                                     headers={"Authorization": "Bearer " + token})
    with urllib.request.urlopen(request, context=ca, timeout=2) as response:
        obj = json.load(response)
    require(not obj["metadata"].get("deletionTimestamp"))
    return obj


def render(template, registration, slot):
    require(registration["spec"]["templateRevision"] == template["revision"])
    values = {"SERVER_ID": registration["metadata"]["name"], "UID": registration["metadata"]["uid"],
              "IPV4": slot["ipv4"], "PORT_TEXT": str(slot["port"])}

    def expand(value):
        if isinstance(value, list):
            return [expand(item) for item in value]
        if isinstance(value, dict):
            return {key: expand(item) for key, item in value.items()}
        if value == "${GAME_SERVICE_PORT}":
            return slot["gameServicePort"]
        if value == "${PORT}":
            return slot["port"]
        if isinstance(value, str):
            for key, text in values.items():
                value = value.replace("${" + key + "}", text)
        return value

    return expand(template["resources"])


def verify(obj, expected):
    """Permit API server generated metadata and known Kubernetes defaults only."""
    require(obj["kind"] == expected["kind"] and obj["apiVersion"] == expected["apiVersion"])
    meta = obj["metadata"]
    for name, value in expected["metadata"].items():
        require(meta[name] == value)
    require(not any(meta.get(k) for k in ("deletionTimestamp", "ownerReferences", "annotations",
                                          "finalizers", "generateName")))
    if obj["kind"] == "ConfigMap":
        require(obj.get("immutable") is True and not obj.get("binaryData") and obj["data"] == expected["data"])
        return
    spec = obj["spec"]
    approved = expected["spec"]
    if obj["kind"] == "Service":
        spec = dict(spec)
        if "clusterIP" not in approved and "clusterIP" in spec:
            ip = spec.pop("clusterIP")
            require(IPv4Address(ip).is_private)
        else:
            ip = approved.get("clusterIP")
        require(spec.pop("clusterIPs", [ip]) == [ip])
        require(spec.pop("ipFamilies", ["IPv4"]) == ["IPv4"])
        require(spec.pop("ipFamilyPolicy", "SingleStack") == "SingleStack")
        require(spec.pop("internalTrafficPolicy", "Cluster") == "Cluster")
        require(spec.pop("sessionAffinity", "None") == "None")
    else:
        spec = json.loads(json.dumps(spec))
        pod = spec["template"]["spec"]
        require(pod.pop("serviceAccount", "astro-game") == "astro-game")
        spec["volumeClaimTemplates"][0].pop("status", None)
    require(spec == approved)


def active(record):
    status = record["status"]
    require(status["state"] == "running")
    require(datetime.fromisoformat(status["deadline"]) > datetime.now(timezone.utc))


def check_reservation(previous, obj, origins):
    old = inventory.parse(previous["data"]["reservations.json"])
    new = inventory.parse(obj["data"]["reservations.json"])
    for entry in (old, new):
        inventory.validate(entry)
    require(old["version"] == new["version"])
    changed, = [(a, b) for a, b in zip(old["slots"], new["slots"], strict=True) if a != b]
    before, after = changed
    require("owner" not in before and after == {**before, "owner": after["owner"]})
    require(approved_origin(after, origins))
    owner = after["owner"]
    record = get(CR_PATH + owner["serverId"])
    require(owner["kind"] == "registration" and owner["uid"] == record["metadata"]["uid"])
    active(record)
    require(record["status"]["stage"] == "reserve_endpoint")
    for field in ("labels", "annotations", "ownerReferences", "finalizers"):
        require(previous["metadata"].get(field) == obj["metadata"].get(field))
    require(previous["data"] == {**obj["data"], "reservations.json": previous["data"]["reservations.json"]})
    for field in ("binaryData", "immutable"):
        require(previous.get(field) == obj.get(field))


def approved_origin(slot, origins):
    origin, = (entry for entry in origins if entry["slot_id"] == slot["id"])
    require(type(origin["port"]) is int)
    if "ingress" not in slot:
        ip = IPv4Address(slot["ipv4"])
        require(not ip.is_unspecified and not ip.is_loopback and not ip.is_multicast and int(ip) != 0xffffffff)
        require(re.fullmatch("[a-z]([-a-z0-9]{0,61}[a-z0-9])?", origin["service"]))
        return (set(origin) == {"slot_id", "service", "port", "direct_ipv4"}
                and origin["port"] == 8777 and origin["direct_ipv4"] == slot["ipv4"])
    return (slot["ingress"] == "playit" and origin == {
        "slot_id": slot["id"], "service": slot["originService"], "port": slot["originServicePort"],
    })


def check_certificate(obj, registration):
    active(registration)
    require(registration["status"]["stage"] == "prepare_resources")
    server = registration["metadata"]["name"]
    uid = registration["metadata"]["uid"]
    meta = obj["metadata"]
    require(meta["labels"] == {"games.astroneer-cluster.github.io/registration-uid": uid})
    require(not any(meta.get(k) for k in ("annotations", "ownerReferences", "finalizers", "generateName")))
    require(obj.get("immutable") is True)
    secret = server + "-checker-health-tls"
    if obj["kind"] == "Secret":
        require(meta["name"] == secret and obj["type"] == "Opaque")
        require(set(obj["data"]) == {"tls.crt", "tls.key", "client-ca.crt"})
    else:
        require(obj["kind"] == "ConfigMap" and meta["name"] == server + "-checker-ready")
        expiry = obj["data"]["notAfter"]
        require(datetime.fromisoformat(expiry) > datetime.now(timezone.utc))
        require(not obj.get("binaryData"))
        require(obj["data"] == dict(registrationUid=uid, secretName=secret,
                                    dnsName=server + "-checker.astro-servers.svc", notAfter=expiry))


def admit(request, template, origins):
    require(request["namespace"] == "astro-servers")
    actor = request["userInfo"]["username"]
    obj = request["object"]
    if request["operation"] == "UPDATE" and obj["kind"] == "ConfigMap":
        require(actor == API and request["name"] == inventory.INVENTORY)
        check_reservation(request["oldObject"], obj, origins)
        return
    scale = request.get("subResource") == "scale"
    if scale:
        require(actor == CONTROL and obj["kind"] == "Scale" and obj["spec"].get("replicas", 0) in (0, 1))
        server = request["name"]
    elif actor == ISSUER:
        require(request["operation"] == "CREATE")
        suffix = "-checker-health-tls" if obj["kind"] == "Secret" else "-checker-ready"
        server = obj["metadata"]["name"].removesuffix(suffix)
    else:
        require(actor == API and request["operation"] == "CREATE")
        server = obj["metadata"]["labels"]["app.kubernetes.io/instance"]
    inventory.identifier(server)
    registration = get(CR_PATH + server)
    status = registration["status"]
    pool = inventory.parse(get(CORE_PATH + inventory.INVENTORY)["data"]["reservations.json"])
    slot = inventory.owned(pool, registration)
    require(approved_origin(slot, origins))
    if actor == ISSUER:
        check_certificate(obj, registration)
        return
    expected = render(template, registration, slot)
    if scale:
        require(status["stage"] == "start_server" and status["resourcesPrepared"])
        if status["state"] != "succeeded":
            active(registration)
        if obj["spec"].get("replicas") == 1:
            # Portable storage still needs a verified previous-writer fence.
            claim, = expected[-1]["spec"]["volumeClaimTemplates"]
            require(claim["spec"]["storageClassName"] == "local-path")
        parent = get(WORKLOAD_PATH + server)
        require(parent["metadata"]["uid"] == request["oldObject"]["metadata"]["uid"])
        require(parent["spec"]["replicas"] in (0, 1))
        expected[-1]["spec"]["replicas"] = parent["spec"]["replicas"]
        verify(parent, expected[-1])
    else:
        active(registration)
        require(status["stage"] == "prepare_resources" and not status.get("resourcesPrepared"))
        target, = (x for x in expected if x["metadata"]["name"] == obj["metadata"]["name"])
        verify(obj, target)


class Handler(BaseHTTPRequestHandler):
    def do_POST(self):
        size = int(self.headers["Content-Length"])
        if self.path.partition("?")[0] != "/verify" or size > 2_000_000:
            self.send_error(400)
            return
        request = json.loads(self.rfile.read(size))["request"]
        response = {"uid": request["uid"], "allowed": False}
        try:
            admit(request, self.server.template, self.server.origins)
            response["allowed"] = True
        except (KeyError, TypeError, ValueError, OSError, IndexError, AttributeError):
            response["status"] = {"message": "Unapproved provisioning resource or unavailable binding"}
        data = json.dumps({"apiVersion": "admission.k8s.io/v1", "kind": "AdmissionReview",
                           "response": response}).encode()
        self.send_response(200)
        self.send_header("Content-Type", "application/json")
        self.send_header("Content-Length", str(len(data)))
        self.end_headers()
        self.wfile.write(data)


if __name__ == "__main__":
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_SERVER)
    context.load_cert_chain("/tls/tls.crt", "/tls/tls.key")
    server = ThreadingHTTPServer(("0.0.0.0", 9443), Handler)
    server.socket = context.wrap_socket(server.socket, server_side=True)
    server.template = inventory.parse((ROOT / "template.json").read_text())
    server.origins = inventory.parse((ROOT / "origins.json").read_text())
    server.serve_forever()
