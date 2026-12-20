"""Issue one checker certificate per reserved registration using a dedicated identity."""

import argparse
import base64
import json
import subprocess
import sys
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path

from cryptography import x509
from cryptography.hazmat.primitives import hashes, serialization
from cryptography.hazmat.primitives.asymmetric import ec
from cryptography.x509.oid import ExtendedKeyUsageOID, NameOID

sys.path.insert(0, str(Path(__file__).resolve().parents[2] /
                       "deploy/k3s/overlays/single-node-playit-provisioning"))
import inventory
from inventory import require


def issue(ca, signing_key, client_ca, dns):
    key = ec.generate_private_key(ec.SECP256R1())
    now = datetime.now(timezone.utc)
    deadline = min(now + timedelta(days=30), ca.not_valid_after.replace(tzinfo=timezone.utc))
    cert = (x509.CertificateBuilder()
            .subject_name(x509.Name([x509.NameAttribute(NameOID.COMMON_NAME, "astro-checker")]))
            .issuer_name(ca.subject)
            .public_key(key.public_key())
            .serial_number(x509.random_serial_number())
            .not_valid_before(now - timedelta(minutes=1))
            .not_valid_after(deadline)
            .add_extension(x509.SubjectAlternativeName([x509.DNSName(dns)]), critical=False)
            .add_extension(x509.ExtendedKeyUsage([ExtendedKeyUsageOID.SERVER_AUTH]), critical=False)
            .sign(signing_key, hashes.SHA256()))
    return {"tls.crt": cert.public_bytes(serialization.Encoding.PEM),
            "tls.key": key.private_bytes(serialization.Encoding.PEM, serialization.PrivateFormat.PKCS8,
                                         serialization.NoEncryption()),
            "client-ca.crt": client_ca}


def validate(data, ca, client_ca, dns):
    cert = x509.load_pem_x509_certificate(data["tls.crt"])
    cert.verify_directly_issued_by(ca)
    names = cert.extensions.get_extension_for_class(x509.SubjectAlternativeName).value
    require(list(names) == [x509.DNSName(dns)])
    require(data["client-ca.crt"] == client_ca)
    key = serialization.load_pem_private_key(data["tls.key"], password=None)
    require(key.public_key().public_numbers() == cert.public_key().public_numbers())
    now = datetime.now(timezone.utc).replace(tzinfo=None)
    require(cert.not_valid_before <= now < cert.not_valid_after <= ca.not_valid_after)
    return cert.not_valid_after.isoformat() + "Z"


def reconcile(record, kubectl, ca, signing_key, client_ca):
    def read(kind, name):
        raw = subprocess.check_output([*kubectl, "get", kind, name, "--ignore-not-found", "-o", "json"])
        if raw.strip():
            return json.loads(raw)

    def create(kind, name, data):
        obj = dict(apiVersion="v1", kind=kind, metadata=dict(name=name, labels=labels),
                   immutable=True, data=data)
        subprocess.run([*kubectl, "create", "-f", "-"], input=json.dumps(obj).encode(),
                       check=True, capture_output=True)
        return read(kind, name)

    server = record["metadata"]["name"]
    uid = record["metadata"]["uid"]
    pool = inventory.parse(read("configmap", inventory.INVENTORY)["data"]["reservations.json"])
    inventory.owned(pool, record)
    secret_name = server + "-checker-health-tls"
    marker_name = server + "-checker-ready"
    dns = server + "-checker.astro-servers.svc"
    labels = {"games.astroneer-cluster.github.io/registration-uid": uid}
    marker = read("configmap", marker_name)
    secret = read("secret", secret_name)
    if not secret:
        require(not marker)
        data = issue(ca, signing_key, client_ca, dns)
        validate(data, ca, client_ca, dns)
        secret = create("Secret", secret_name,
                        {key: base64.b64encode(value).decode() for key, value in data.items()})
    require(secret["metadata"]["labels"] == labels and secret["immutable"])
    require(not secret["metadata"].get("deletionTimestamp"))
    data = {k: base64.b64decode(v, validate=True) for k, v in secret["data"].items()}
    expiry = validate(data, ca, client_ca, dns)
    ready = dict(registrationUid=uid, secretName=secret_name, dnsName=dns, notAfter=expiry)
    if not marker:
        current = read("astroneerserver", server)
        require(current["metadata"]["uid"] == uid)
        inventory.owned(pool, current)
        marker = create("ConfigMap", marker_name, ready)
        print(f"{server} checker certificate issued", flush=True)
    require(marker["metadata"]["labels"] == labels and marker["immutable"] and marker["data"] == ready)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--context", required=True)
    parser.add_argument("--ca", required=True, type=Path)
    parser.add_argument("--key", required=True, type=Path)
    parser.add_argument("--client-ca", required=True, type=Path)
    parser.add_argument("--watch", action="store_true")
    parser.add_argument("--impersonate-issuer", action="store_true", help="isolated RBAC test only")
    args = parser.parse_args()
    if not args.context.strip():
        parser.error("explicit context required")
    ca = x509.load_pem_x509_certificate(args.ca.read_bytes())
    key = serialization.load_pem_private_key(args.key.read_bytes(), password=None)
    client_ca = args.client_ca.read_bytes()
    x509.load_pem_x509_certificate(client_ca)
    kubectl = ["kubectl", "--context", args.context, "-n", "astro-servers", "--request-timeout=5s"]
    if args.impersonate_issuer:
        kubectl.extend(["--as", "system:serviceaccount:astro-router:astro-checker-issuer"])
    while True:
        records = json.loads(subprocess.check_output([*kubectl, "get", "astroneerservers", "-o", "json"]))
        for record in records["items"]:
            status = record.get("status", {})
            if status.get("stage") != "prepare_resources" or status.get("state") != "running":
                continue
            try:
                reconcile(record, kubectl, ca, key, client_ca)
            except (ValueError, KeyError, TypeError, subprocess.CalledProcessError):
                print("Checker issuance blocked. Check registration, PKI and resource ownership.", file=sys.stderr)
                if not args.watch:
                    sys.exit(1)
        if not args.watch:
            return
        time.sleep(2)


if __name__ == "__main__":
    main()
