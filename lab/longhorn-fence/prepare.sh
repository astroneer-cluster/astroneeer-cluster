#!/usr/bin/env bash
# Run inside the dedicated host workspace, with the three private QEMU VMs already running.
set -euo pipefail
umask 077
test -f kubeconfig && test -f vm3.uuid && test -f vm3.pid
export KUBECONFIG="$PWD/kubeconfig"
test "$(kubectl get nodes -o name | sort)" = "$(printf 'node/lab2\nnode/lab3\nnode/lab4')"
test "$(kubectl get node lab3 -o jsonpath='{.status.nodeInfo.systemUUID}' | tr '[:upper:]' '[:lower:]')" = "$(cat vm3.uuid)"
test -z "$(kubectl get pv -o name)"
test -z "$(kubectl get volumeattachment -o name)"
test -z "$(kubectl -n astro-servers get pods -o name)"
test "$(kubectl get csidriver driver.longhorn.io -o jsonpath='{.spec.attachRequired}')" = true
kubectl get ns kube-system -o jsonpath='{.metadata.uid}' >cluster.uid
mkdir tls
cd tls
issue() {
  local name="$1" use="$2" san="${3:-}"
  openssl req -x509 -newkey rsa:2048 -nodes -days 1 -subj "/CN=$name-root" \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' -keyout "$name-ca.key" -out "$name-ca.crt" 2>/dev/null
  openssl req -new -newkey rsa:2048 -nodes -subj "/CN=$name" \
    -keyout "$name.key" -out "$name.csr" 2>/dev/null
  printf 'extendedKeyUsage=%s\n' "$use" >ext
  if [ -n "$san" ]; then printf 'subjectAltName=%s\n' "$san" >>ext; fi
  openssl x509 -req -in "$name.csr" -CA "$name-ca.crt" -CAkey "$name-ca.key" \
    -CAcreateserial -days 1 -extfile ext -out "$name.crt" 2>/dev/null
  rm -f -- "$name-ca.key" "$name.csr" "$name-ca.srl" ext
}
issue authority serverAuth IP:172.29.142.1
issue control serverAuth DNS:astro-router-control.astro-router.svc
issue checker serverAuth DNS:factory-checker.astro-servers.svc,DNS:second-checker.astro-servers.svc
issue ingress serverAuth IP:172.29.142.2,IP:172.29.142.3,IP:172.29.142.4
for role in provider-client relay-client api-client checker-client management-client; do
  issue "$role" clientAuth
done
openssl rand -hex 32 >operator
cd ..
python3 -B provision.py setup
