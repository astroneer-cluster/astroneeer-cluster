"""Exercise admission on an isolated, writer-free K3s cluster. Leaves a failed fixture."""

import argparse
import copy
import json
import subprocess
import sys
import uuid
from datetime import datetime, timedelta, timezone
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[2] /
                       "deploy/k3s/base/provisioning"))
import admission
import inventory
from inventory import require


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    parser.add_argument("--cluster-uid", required=True, help="disposable kube-system UID")
    parser.add_argument("--template", type=Path, required=True)
    parser.add_argument("--slot", required=True, help="dedicated, free, prewired test slot")
    parser.add_argument("--server", required=True)
    parser.add_argument("--prepare-only", action="store_true", help="pause to exercise issuer and resume")
    args = parser.parse_args()
    inventory.identifier(args.server)
    require(args.context.strip() and args.cluster_uid.strip())
    template = inventory.parse(args.template.read_text())
    api = admission.API
    control = admission.CONTROL

    def run(*argv, actor=None, obj=None, deny=False):
        cmd = ["kubectl", "--context", args.context, "--namespace", "astro-servers"]
        if actor:
            cmd.extend(["--as", actor])
        cmd.extend(argv)
        result = subprocess.run(cmd, capture_output=True, text=True, input=json.dumps(obj) if obj else None)
        if deny:
            if not result.returncode or "denied the request: Unapproved provisioning" not in result.stderr:
                raise SystemExit("Expected webhook denial. " + result.stderr)
            return
        if result.returncode:
            raise SystemExit(result.stderr)
        return json.loads(result.stdout) if result.stdout.strip() else None

    require(run("get", "namespace", "kube-system", "-o", "json")["metadata"]["uid"] == args.cluster_uid)
    cm = run("get", "cm", inventory.INVENTORY, "-o", "json", actor=api)
    pool = inventory.parse(cm["data"]["reservations.json"])
    inventory.validate(pool)
    slot, = (x for x in pool["slots"] if x["id"] == args.slot)
    require(pool["version"] == 1 or slot["ingress"] == "playit")
    record = run("get", "astroneerserver", args.server, "--ignore-not-found", "-o", "json", actor=api)

    def persist(status):
        nonlocal record
        patch = [{"op": "test", "path": "/metadata/uid", "value": record["metadata"]["uid"]},
                 {"op": "test", "path": "/metadata/resourceVersion", "value": record["metadata"]["resourceVersion"]},
                 {"op": "add", "path": "/status", "value": status}]
        record = run("patch", "astroneerserver", args.server, "--subresource=status", "--type=json",
                     "-p", json.dumps(patch), "-o", "json", actor=api)

    if not record:
        require("owner" not in slot)
        obj = json.loads((Path(__file__).parent / "fixtures/registration.json").read_text())
        now = datetime.now(timezone.utc)
        obj["metadata"]["name"] = args.server
        obj["spec"].update(serverId=args.server, creator="admission-test", acceptedAt=now.isoformat(),
                           templateRevision=template["revision"], operationId=f"api-{uuid.uuid4()}")
        record = run("create", "-f", "-", "-o", "json", actor=api, obj=obj)
    require(record["spec"]["creator"] == "admission-test")
    if "status" not in record:
        now = datetime.fromisoformat(record["spec"]["acceptedAt"])
        persist(dict(stage="reserve_endpoint", state="running", deadline=(now + timedelta(minutes=15)).isoformat()))
    require(record["spec"]["creator"] == "admission-test" and record["status"]["state"] == "running")
    if "owner" not in slot:
        slot["owner"] = dict(kind="registration", serverId=args.server, uid=record["metadata"]["uid"])
        cm["data"]["reservations.json"] = json.dumps(pool)
        run("replace", "-f", "-", "-o", "json", actor=api, obj=cm)
    require(slot["owner"]["uid"] == record["metadata"]["uid"])
    if record["status"]["stage"] == "reserve_endpoint":
        persist({**record["status"], "stage": "prepare_resources", "routeRevision": inventory.revision(slot),
                 "endpoint": {"ipv4": slot["ipv4"], "port": slot["port"]}})
    inventory.owned(pool, record)
    expected = admission.render(template, record, slot)
    if args.prepare_only:
        print("Prepared disposable registration and reservation")
        return
    if record["status"]["stage"] == "prepare_resources":
        for obj in expected:
            if obj["kind"] == "StatefulSet":
                changes = [
                    ("spec.replicas", 1),
                    ("spec.template.spec.hostNetwork", True),
                    ("spec.template.spec.containers.0.image", "unapproved"),
                    ("spec.template.spec.containers.0.securityContext", {"privileged": True}),
                    ("spec.template.spec.volumes.0", {"name": "playit-game-config", "hostPath": {"path": "/tmp"}}),
                    ("spec.template.spec.volumes.1.secret.secretName", "unapproved"),
                    ("spec.volumeClaimTemplates.0.spec.storageClassName", "unapproved"),
                ]
            elif obj["kind"] == "Service":
                changes = [("spec.selector", {"invalid": "selector"})]
                if obj["spec"].get("ports"):
                    changes.append(("spec.type", "NodePort"))
                if obj["metadata"]["name"] == args.server + "-game":
                    changes.append(("spec.ports.0.port", slot["gameServicePort"] % 65535 + 1))
            else:
                changes = [("data.SERVER_PORT", "42")]
            current = run("get", obj["kind"], obj["metadata"]["name"], "--ignore-not-found", "-o", "json",
                          actor=api)
            if current:
                admission.verify(current, obj)
                continue
            for path, value in changes:
                invalid = copy.deepcopy(obj)
                dest = invalid
                fields = path.split(".")
                for field in fields[:-1]:
                    dest = dest[int(field) if field.isdigit() else field]
                last = fields[-1]
                dest[int(last) if last.isdigit() else last] = value
                run("create", "-f", "-", "--dry-run=server", actor=api, obj=invalid, deny=True)
                print("Denied", obj["kind"], path)
            current = run("create", "-f", "-", "-o", "json", actor=api, obj=obj)
            admission.verify(current, obj)
            print("Approved", obj["kind"], obj["metadata"]["name"])
        persist({**record["status"], "stage": "start_server", "resourcesPrepared": True})
    for count in (0, 1):
        run("patch", "statefulset", args.server, "--subresource=scale", "--type=merge", "-o", "json",
            "--dry-run=server", "-p", json.dumps({"spec": {"replicas": count}}), actor=control)
    persist({**record["status"], "state": "failed", "errorCode": "route_rejected"})
    run("patch", "statefulset", args.server, "--subresource=scale", "--type=merge", "-o", "json",
        "--dry-run=server", "-p", '{"spec":{"replicas":1}}', actor=control, deny=True)
    print("Confirmed active scale and terminal denial. Keep all fixture resources until cluster disposal.")


if __name__ == "__main__":
    main()
