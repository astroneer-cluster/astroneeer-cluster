"""Read one fresh group of Kubernetes resources with dedicated lab credentials."""
import base64
from concurrent.futures import ThreadPoolExecutor
import http.client
import json
from pathlib import Path
import ssl
import subprocess
import tempfile
import threading
from urllib.parse import urlsplit

from fence import DRIVER, Hold, NAMESPACE, require, uid

LISTS = {
    "sts": f"/apis/apps/v1/namespaces/{NAMESPACE}/statefulsets",
    "pods": f"/api/v1/namespaces/{NAMESPACE}/pods",
    "claims": f"/api/v1/namespaces/{NAMESPACE}/persistentvolumeclaims",
    "pvs": "/api/v1/persistentvolumes",
    "nodes": "/api/v1/nodes",
    "attachments": "/apis/storage.k8s.io/v1/volumeattachments",
    "longhorn": "/apis/longhorn.io/v1beta2/namespaces/longhorn-system/volumes",
}


def tls(config):
    args = ["kubectl", "--kubeconfig", config["kubeconfig"], "config", "view",
            "--raw", "--minify", "--flatten", "-o", "json"]
    view = json.loads(subprocess.run(args, capture_output=True, check=True,
                                     timeout=10).stdout)
    cluster = view["clusters"][0]["cluster"]
    require(not cluster.get("insecure-skip-tls-verify") and cluster["server"] in config["api_servers"],
            "API trust mismatch")
    user = view["users"][0]["user"]
    context = ssl.SSLContext(ssl.PROTOCOL_TLS_CLIENT)
    context.load_verify_locations(cadata=base64.b64decode(cluster["certificate-authority-data"]).decode())
    with tempfile.TemporaryDirectory() as temp:
        cert, key = Path(temp) / "client.crt", Path(temp) / "client.key"
        cert.write_bytes(base64.b64decode(user["client-certificate-data"]))
        key.write_bytes(base64.b64decode(user["client-key-data"]))
        context.load_cert_chain(cert, key)
    return context


class Cluster:
    def __init__(self, config):
        self.context = tls(config)
        self.config = config
        self.pool = ThreadPoolExecutor(max_workers=16)
        self.local = threading.local()
        self.endpoints = [urlsplit(url) for url in config["api_servers"]]
        require(self.endpoints and all(url.scheme == "https" and url.hostname and not url.username
                and not url.query and not url.path for url in self.endpoints), "invalid API endpoint")
        self.primary = self.endpoints[0]

    def _fetch(self, endpoint, path):
        conn = getattr(self.local, "connection", None)
        if not conn or conn.host != endpoint.hostname or conn.port != (endpoint.port or 443):
            if conn:
                conn.close()
            conn = self.local.connection = http.client.HTTPSConnection(
                endpoint.hostname, endpoint.port, context=self.context, timeout=1.35)
        try:
            conn.request("GET", path, headers={"Accept": "application/json"})
            response = conn.getresponse()
            body = response.read()
            if response.status in {502, 503, 504}:
                raise ConnectionError("Kubernetes temporarily unavailable")
            require(response.status == 200, f"Kubernetes read failed ({response.status})")
            return json.loads(body)
        except Exception:
            conn.close()
            raise

    def read(self, admission=True):
        paths = LISTS.copy()
        paths["driver"] = "/apis/storage.k8s.io/v1/csidrivers/" + DRIVER
        if admission:
            paths["webhook"] = ("/apis/admissionregistration.k8s.io/v1/"
                                "validatingwebhookconfigurations/" + self.config["webhook_name"])
        first = self.primary
        for endpoint in [first] + [url for url in self.endpoints if url != first]:
            jobs = {key: self.pool.submit(self._fetch, endpoint, path) for key, path in paths.items()}
            try:
                snapshot = {key: job.result() for key, job in jobs.items()}
            except (OSError, http.client.HTTPException):
                continue  # Never combine partial observations across API servers.
            self.primary = endpoint
            if admission:
                verify_rules(self.config, snapshot.pop("webhook"))
            driver = snapshot.pop("driver")
            uid(driver, DRIVER)
            require(driver["spec"]["attachRequired"] is True, "CSI admission bypass")
            return {key: value["items"] for key, value in snapshot.items()}
        raise Hold("Kubernetes unavailable")


def verify_rules(config, resource):
    uid(resource, config["webhook_name"])
    expected = {("pods", "pods/binding"), ("volumeattachments",)}
    for hook in resource["webhooks"]:
        require(hook["failurePolicy"] == "Fail" and hook["sideEffects"] == "None"
                and "v1" in hook["admissionReviewVersions"]
                and hook.get("matchPolicy", "Equivalent") == "Equivalent"
                and not hook.get("objectSelector") and not hook.get("matchConditions")
                and hook["clientConfig"] == {"url": config["webhook_url"],
                                            "caBundle": config["ca_bundle"]}
                and len(hook["rules"]) == 1, "admission protection changed")
        rule = hook["rules"][0]
        resources = tuple(sorted(rule["resources"]))
        require(resources in expected, "missing or duplicate admission rule")
        expected.remove(resources)
        pods = resources[0] == "pods"
        namespace = {"matchLabels": {"kubernetes.io/metadata.name": NAMESPACE}} if pods else {}
        require((hook.get("namespaceSelector") or {}) == namespace
                and rule["operations"] == ["CREATE"] and rule["apiVersions"] == ["v1"]
                and rule["apiGroups"] == ([""] if pods else ["storage.k8s.io"])
                and rule.get("scope", "*") in ("*", "Namespaced" if pods else "Cluster"),
                "admission scope changed")
    require(not expected, "missing webhook")


def named(objects, name):
    found = [entry for entry in objects if entry["metadata"]["name"] == name]
    require(len(found) == 1, "missing or duplicate Kubernetes object")
    return found[0]


def resources(snapshot, sid, include_pod=True):
    pvc_name = f"saved-{sid}-0"
    pvc = named(snapshot["claims"], pvc_name)
    pv_name = pvc["spec"]["volumeName"]
    pv = named(snapshot["pvs"], pv_name)
    handle = pv["spec"]["csi"]["volumeHandle"]
    require(sum(p["spec"].get("csi", {}).get("volumeHandle") == handle
                for p in snapshot["pvs"]) == 1, "duplicate volume handle")
    result = dict(sts=named(snapshot["sts"], sid), pvc=pvc, pv=pv,
                  longhorn=named(snapshot["longhorn"], handle),
                  attachments=[item for item in snapshot["attachments"]
                               if item["spec"]["source"].get("persistentVolumeName") == pv_name])
    if include_pod:
        users = [pod for pod in snapshot["pods"]
                 if any(v.get("persistentVolumeClaim", {}).get("claimName") == pvc_name
                        for v in pod["spec"].get("volumes", []))]
        require(len(users) == 1, "missing or multiple writers")
        result["pod"] = named(users, sid+"-0")
        result["node"] = named(snapshot["nodes"], result["pod"]["spec"]["nodeName"])
    return result
