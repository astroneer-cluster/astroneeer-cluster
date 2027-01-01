"""Build the private, three-node Longhorn exercise in a disposable K3s cluster."""
import argparse
import base64
import hashlib
import json
import os
from pathlib import Path
import subprocess
import time

ROOT = Path.cwd()
TLS = ROOT / "tls"
ROUTER = "astro-router"
GAMES = "astro-servers"
SAVED = "/astrotux/AstroneerServer/Astro/Saved"
SERVERS = {"factory": 18777, "second": 18778}
IMAGE = "docker.io/library/python:3.12-alpine"
GAME = "ghcr.io/astroneer-cluster/astroneer-game-server@sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e"
WEBHOOK = "https://172.29.142.1:9444/admit"
ENDPOINTS = [f"https://172.29.142.{i}:6443" for i in (2, 3, 4)]
CONTROL = "astro-router-control"
RELAY = "astro-router-relay"
RUNTIME = "/opt/astro-lab"


def k(*args, data=None):
    return subprocess.run(["kubectl", "--kubeconfig", str(ROOT / "kubeconfig"), *args],
                          input=data, text=True, check=True, stdout=subprocess.PIPE).stdout


def get(*args):
    return json.loads(k("get", *args, "-o", "json"))


def guard():
    if ROOT.stat().st_mode & 0o077 or get("namespace", "kube-system")["metadata"]["uid"] != (
            ROOT / "cluster.uid").read_text().strip():
        raise RuntimeError("wrong host or cluster")
    if k("config", "view", "--minify", "-o", "jsonpath={.clusters[0].cluster.server}") not in ENDPOINTS:
        raise RuntimeError("wrong K3s endpoint")


def create(kind, name, ns, spec=None, version="v1", **extra):
    meta = dict(name=name)
    if ns:
        meta["namespace"] = ns
    obj = dict(apiVersion=version, kind=kind, metadata=meta, **extra)
    if spec is not None:
        obj["spec"] = spec
    k("create", "-f", "-", data=json.dumps(obj))


def role(ns, name, resources, verbs):
    kind = "role" if ns else "clusterrole"
    opts = ["-n", ns] if ns else []
    k(*opts, "create", kind, name, "--verb=" + verbs, "--resource=" + resources)
    k(*opts, "create", kind+"binding", name, "--"+kind+"="+name,
      "--serviceaccount=astro-router:" + CONTROL)


def secret(ns, name, files):
    k("-n", ns, "create", "secret", "generic", name, *["--from-file=" + str(TLS / file)
                                                       for file in files])


def label(name):
    return {"app.kubernetes.io/name": name}


def service(ns, name, ports, node_port=None, selector=None, local=False):
    spec = dict(selector=label(selector or name), ports=ports)
    if node_port:
        spec.update(type="NodePort")
        spec["ports"][0]["nodePort"] = node_port
        if local:
            spec["externalTrafficPolicy"] = "Local"
    create("Service", name, ns, spec)


def port(name, number, udp=False):
    return dict(name=name, port=number, targetPort=number, protocol="UDP" if udp else "TCP")


def env(values, downward=None):
    variables = [dict(name=key, value=str(value)) for key, value in values.items()]
    for name, field in (downward or {}).items():
        variables.append(dict(name=name, valueFrom=dict(fieldRef=dict(fieldPath="metadata."+field))))
    return variables


def mount(name, path, writable=False):
    return dict(name=name, mountPath=path, readOnly=not writable)


def tls(name):
    return dict(name="tls", secret=dict(secretName=name, defaultMode=0o440))


def runtime():
    return dict(name="runtime", hostPath=dict(path=RUNTIME, type="Directory"))


def binary(name, command, values, downward=None):
    return dict(name=name, image=IMAGE, command=[RUNTIME+"/ld-linux-x86-64.so.2",
                "--library-path", RUNTIME, RUNTIME+"/"+name, *command],
                env=env(values, downward), volumeMounts=[mount("runtime", RUNTIME), mount("tls", "/tls")],
                securityContext=dict(allowPrivilegeEscalation=False, readOnlyRootFilesystem=True,
                                     capabilities=dict(drop=["ALL"])))


def pod(containers, volumes, account, token=False):
    return dict(serviceAccountName=account, automountServiceAccountToken=token, volumes=volumes,
                containers=containers, securityContext=dict(runAsUser=1000, runAsGroup=1000,
                fsGroup=1000, runAsNonRoot=True, seccompProfile=dict(type="RuntimeDefault")))


def setup():
    k("create", "namespace", ROUTER)
    for name in (CONTROL, RELAY, "astro-api"):
        k("-n", ROUTER, "create", "sa", name)
    role(ROUTER, "lab-lookup", "pods", "get")
    role(ROUTER, "lab-state", "configmaps,leases.coordination.k8s.io", "get,update")
    role(GAMES, "lab-world", "pods,persistentvolumeclaims,statefulsets", "get")
    role(GAMES, "lab-scale", "statefulsets/scale", "get,update")
    role(None, "lab-storage", "nodes,persistentvolumes", "get")
    create("Lease", CONTROL, ROUTER, {}, "coordination.k8s.io/v1")
    create("StorageClass", "astro-worlds", None, version="storage.k8s.io/v1",
           provisioner="driver.longhorn.io", reclaimPolicy="Retain", volumeBindingMode="Immediate",
           parameters=dict(numberOfReplicas="3", replicaSoftAntiAffinity="disabled", dataEngine="v1"))
    secret(GAMES, "checker", ["checker.crt", "checker.key", "checker-client-ca.crt",
                             "management-client-ca.crt"])
    secret(ROUTER, CONTROL, ["control.crt", "control.key", "api-client-ca.crt", "relay-client-ca.crt",
                             "authority-ca.crt", "provider-client.crt", "provider-client.key",
                             "checker-ca.crt", "checker-client.crt", "checker-client.key"])
    secret(ROUTER, RELAY, ["control-ca.crt", "relay-client.crt", "relay-client.key"])
    secret(ROUTER, "astro-api", ["control-ca.crt", "api-client.crt", "api-client.key",
                                "checker-ca.crt", "management-client.crt", "management-client.key",
                                "operator"])
    secret(ROUTER, "ingress", ["ingress.crt", "ingress.key"])
    create("ConfigMap", "probe", GAMES, data={"probe_game.py": (Path(__file__).parent /
                                                             "probe_game.py").read_text()})
    for sid, p in SERVERS.items():
        service(GAMES, sid+"-checker", [port("health", 8443), port("management", 8444)], selector=sid)
        create("ConfigMap", "astro-router-state-"+sid, ROUTER,
               data={"state.json": json.dumps(dict(server_id=sid, intent="automatic", operations=[]))})
        service(ROUTER, RELAY+"-"+sid, [port("game", p, True)], p+12000, selector=RELAY)
    service(ROUTER, CONTROL, [port("control", 8443), port("relay", 8445)])
    # Both ingress nodes host an API replica. Avoid sending a request to
    # the failed peer while Kubernetes still lists its endpoint as ready.
    service(ROUTER, "astro-api", [port("https", 8443)], 30443, local=True)
    fingerprint = hashlib.sha256(subprocess.check_output(
        ["openssl", "x509", "-in", str(TLS/"provider-client.crt"), "-outform", "DER"])).hexdigest()
    config = dict(authority="fence-a", controller_sha256=fingerprint, server_id="factory",
                  fixed_server_id="second", previous_node="lab3", target_node="lab4",
                  api_servers=ENDPOINTS, kubeconfig=str(ROOT/"kubeconfig"), qmp=str(ROOT/"vm3.sock"),
                  pidfile=str(ROOT/"vm3.pid"), disks=[str(ROOT/"node3.img"), str(ROOT/"storage3.img")],
                  webhook_name="lab-fence", webhook_url=WEBHOOK, webhook_ca=str(TLS/"authority-ca.crt"))
    (ROOT / "fence.json").write_text(json.dumps(config))

def checker(sid):
    config = dict(CHECKER_SERVER_ID=sid, CHECKER_POLL_SECS=2,
                  CHECKER_CONFIG_DIR=SAVED+"/Config/WindowsServer",
                  CHECKER_SOCKET="/run/private/checker.sock", CHECKER_STATE_DIR="/run/private",
                  CHECKER_HEALTH_LISTEN="0.0.0.0:8443", CHECKER_MANAGEMENT_LISTEN="0.0.0.0:8444")
    for name, client in (("HEALTH", "checker-client"), ("MANAGEMENT", "management-client")):
        key = "CHECKER_"+name+"_"
        config.update({key+"TLS_CERT_FILE": "/tls/checker.crt", key+"TLS_KEY_FILE": "/tls/checker.key",
                       key+"CLIENT_CA_FILE": "/tls/"+client+"-ca.crt"})
    instance = binary("astro-checker", [], config, {"CHECKER_POD_UID": "uid"})
    instance["name"] = "checker"
    instance["command"] = ["sh", "-ec", 'umask 077; mkdir -p /run/private; exec "$@"',
                           "checker", *instance["command"]]
    instance["volumeMounts"] += [mount("saved", SAVED), mount("socket", "/run", True)]
    return instance


def game_spec(sid, steam):
    p = SERVERS[sid]
    volumes = [runtime(), tls("checker"), dict(name="socket", emptyDir={})]
    instance = dict(name="game", image=IMAGE, command=["python3", "-B", "/probe/probe_game.py"],
                    env=env(dict(SERVER_ID=sid, GAME_PORT=p), {"POD_UID": "uid"}),
                    ports=[dict(name="game", protocol="UDP", containerPort=p)],
                    volumeMounts=[mount("saved", SAVED, True), mount("probe", "/probe")])
    if steam and sid == "factory":
        instance.update(image=GAME, workingDir="/tmp", args=["serve", "-p", "/astrotux/AstroneerServer",
                        "-d", "/astrotux/libs/depotdownloader"], env=env(dict(
            HOME="/tmp", ASTRO_PUBLIC_IP=(ROOT/"public.ip").read_text().strip(), ASTRO_PORT=p)),
            volumeMounts=[mount("saved", SAVED, True), mount("build", "/astrotux/AstroneerServer", True)])
        del instance["command"]
        volumes += [dict(name="build", emptyDir={}), dict(name="password", secret=dict(secretName="steam-lab"))]
        init = dict(name="settings", image=IMAGE, command=["python3", "-B", "-c",
                    "import pathlib, os; os.umask(0o077); root=pathlib.Path('"+SAVED+"/Config/WindowsServer'); "
                    "root.mkdir(parents=True,exist_ok=True); path=root/'AstroServerSettings.ini'; "
                    "password=pathlib.Path('/password/password').read_text().strip(); "
                    "path.exists() or path.write_text('[/Script/Astro.AstroServerSettings]\\nServerPassword='+password+'\\nServerName=Astro HA Lab\\nAutoSaveGameInterval=60\\n')"],
                    volumeMounts=[mount("saved", SAVED, True), mount("password", "/password")])
        build = dict(name="install", image=GAME, workingDir="/tmp", env=env({"HOME":"/tmp"}),
                     args=["install", "-p", "/astrotux/AstroneerServer", "-d", "/astrotux/libs/depotdownloader"],
                     volumeMounts=[mount("build", "/astrotux/AstroneerServer", True)])
    else:
        volumes.append(dict(name="probe", configMap=dict(name="probe")))
    spec = pod([instance, checker(sid)], volumes, "default")
    if steam and sid == "factory":
        spec["initContainers"] = [init, build]
    spec["terminationGracePeriodSeconds"] = 120 if steam and sid == "factory" else 10
    if sid == "factory":
        expr = lambda nodes: dict(matchExpressions=[dict(key="kubernetes.io/hostname", operator="In",
                                                        values=nodes)])
        spec["affinity"] = dict(nodeAffinity=dict(
            requiredDuringSchedulingIgnoredDuringExecution=dict(nodeSelectorTerms=[expr(["lab3", "lab4"])]),
            preferredDuringSchedulingIgnoredDuringExecution=[dict(weight=100, preference=expr(["lab3"]))]))
    else:
        spec["nodeSelector"] = {"kubernetes.io/hostname": "lab2"}
    return spec


def game(sid, steam):
    spec = game_spec(sid, steam)
    claim = dict(metadata=dict(name="saved"), spec=dict(storageClassName="astro-worlds",
                accessModes=["ReadWriteOnce"], resources=dict(requests=dict(storage="1Gi"))))
    template = dict(metadata=dict(labels=label(sid)), spec=spec)
    create("StatefulSet", sid, GAMES, dict(replicas=1, serviceName=sid+"-checker",
           selector=dict(matchLabels=label(sid)), template=template, volumeClaimTemplates=[claim],
           persistentVolumeClaimRetentionPolicy=dict(whenDeleted="Retain", whenScaled="Retain")), "apps/v1")


def webhook():
    target = dict(url=WEBHOOK, caBundle=base64.b64encode((TLS/"authority-ca.crt").read_bytes()).decode())
    common = dict(clientConfig=target, failurePolicy="Fail", sideEffects="None", matchPolicy="Equivalent",
                  admissionReviewVersions=["v1"], timeoutSeconds=10)
    rules = []
    for name, group, resources in (("pod", "", ["pods", "pods/binding"]),
                                   ("volume", "storage.k8s.io", ["volumeattachments"])):
        rule = dict(apiGroups=[group], apiVersions=["v1"], operations=["CREATE"], resources=resources)
        hook = dict(name=name+".lab.astro.invalid", rules=[rule], **common)
        if not group:
            hook["namespaceSelector"] = dict(matchLabels={"kubernetes.io/metadata.name": GAMES})
        rules.append(hook)
    create("ValidatingWebhookConfiguration", "lab-fence", None, version="admissionregistration.k8s.io/v1",
           webhooks=rules)


def deployment(name, spec, replicas, nodes):
    spec["affinity"] = dict(nodeAffinity=dict(requiredDuringSchedulingIgnoredDuringExecution=dict(
        nodeSelectorTerms=[dict(matchExpressions=[dict(key="kubernetes.io/hostname", operator="In",
                                                        values=nodes)])])))
    if replicas > 1:
        spec["affinity"]["podAntiAffinity"] = dict(requiredDuringSchedulingIgnoredDuringExecution=[
            dict(labelSelector=dict(matchLabels=label(name)), topologyKey="kubernetes.io/hostname")])
    template = dict(metadata=dict(labels=label(name)), spec=spec)
    create("Deployment", name, ROUTER, dict(replicas=replicas, selector=dict(matchLabels=label(name)),
                                           template=template), "apps/v1")


def settings(steam):
    host = (ROOT/"public.ip").read_text().strip() if steam else "192.0.2.1"
    registry = dict(servers=[dict(server_id=sid, policy="always_on", endpoint=f"{host}:{p}",
                     listener_port=p, game_service_port=p, recovery=dict(authority="fence-a",
                     max_age_seconds=15)) for sid, p in SERVERS.items()])
    create("ConfigMap", "registry", ROUTER, data={"registry.json": json.dumps(registry)})
    def files(client, server):
        return dict(ca_file="/tls/"+server+"-ca.crt", cert_file="/tls/"+client+".crt",
                    key_file="/tls/"+client+".key")
    config = dict(listen="127.0.0.1:8080", checker_tls=files("management-client", "checker"),
                  router_control=dict(url="https://astro-router-control.astro-router.svc:8443",
                                      tls=files("api-client", "control")),
                  servers=[dict(id=sid, checker_url=f"https://{sid}-checker.astro-servers.svc:8444")
                           for sid in SERVERS], callers=[dict(id="operator", token_file="/tls/operator",
                           permissions={sid:"operate" for sid in SERVERS})])
    nginx = """pid /tmp/nginx.pid;
events {}
http {
  access_log off;
  client_body_temp_path /tmp/body;
  proxy_temp_path /tmp/proxy;
  fastcgi_temp_path /tmp/fastcgi;
  uwsgi_temp_path /tmp/uwsgi;
  scgi_temp_path /tmp/scgi;
  server {
    listen 8443 ssl;
    ssl_certificate /ingress/ingress.crt;
    ssl_certificate_key /ingress/ingress.key;
    location /api/ { proxy_pass http://127.0.0.1:8080; }
  }
}
"""
    create("ConfigMap", "api", ROUTER, data={"config.json": json.dumps(config), "nginx.conf": nginx})


def api():
    backend = binary("astro-api", ["serve", "--config", "/config/config.json"], {})
    backend["volumeMounts"].append(mount("api", "/config"))
    frontend = dict(name="https", image="docker.io/library/nginx:1.28-alpine",
                    command=["nginx", "-c", "/config/nginx.conf", "-g", "daemon off;"],
                    volumeMounts=[mount("api", "/config"), mount("ingress", "/ingress"),
                                  mount("tmp", "/tmp", True)], readinessProbe=dict(tcpSocket=dict(port=8443)))
    volumes = [runtime(), tls("astro-api"), dict(name="ingress", secret=dict(secretName="ingress")),
               dict(name="api", configMap=dict(name="api")), dict(name="tmp", emptyDir={})]
    deployment("astro-api", pod([backend, frontend], volumes, "astro-api"), 2, ["lab2", "lab4"])


def router(mode):
    control = mode == "control"
    name = CONTROL if control else RELAY
    config = dict(ROUTER_REGISTRY_FILE="/registry/registry.json", ROUTER_RECOVERY_ENABLED="true",
                  ROUTER_RECOVERY_PROFILE="longhorn-qemu")
    if control:
        config.update(ROUTER_LIFECYCLE_ENABLED="true", ROUTER_LEADER_ELECTION="true",
                      ROUTER_CONTROL_LISTEN="0.0.0.0:8443", ROUTER_RELAY_CONTROL_LISTEN="0.0.0.0:8445",
                      ROUTER_RECOVERY_URL="https://172.29.142.1:9443", ROUTER_RECOVERY_AUTHORITY="fence-a")
        keys = dict(CONTROL_TLS_CERT="control.crt", CONTROL_TLS_KEY="control.key",
                    CONTROL_CLIENT_CA="api-client-ca.crt", RELAY_CLIENT_CA="relay-client-ca.crt",
                    CHECKER_SERVER_CA="checker-ca.crt", CHECKER_CLIENT_CERT="checker-client.crt",
                    CHECKER_CLIENT_KEY="checker-client.key", RECOVERY_SERVER_CA="authority-ca.crt",
                    RECOVERY_CLIENT_CERT="provider-client.crt", RECOVERY_CLIENT_KEY="provider-client.key")
    else:
        keys = dict(RELAY_SERVER_CA="control-ca.crt", RELAY_CLIENT_CERT="relay-client.crt",
                    RELAY_CLIENT_KEY="relay-client.key")
    config.update({"ROUTER_"+key+"_FILE": "/tls/"+value for key, value in keys.items()})
    container = binary("astro-router", [mode], config, {"ROUTER_POD_UID": "uid", "ROUTER_POD_NAME": "name"})
    container["volumeMounts"].append(mount("registry", "/registry"))
    if control:
        container["readinessProbe"] = dict(tcpSocket=dict(port=8443), periodSeconds=2)
    volumes = [runtime(), tls(name), dict(name="registry", configMap=dict(name="registry"))]
    spec = pod([container], volumes, name, control)
    deployment(name, spec, 2 if control else 1, ["lab2", "lab4"])


def main():
    os.umask(0o077)
    parser = argparse.ArgumentParser()
    parser.add_argument("stage", choices=["setup", "games", "webhook", "services"])
    parser.add_argument("--steam", action="store_true")
    args = parser.parse_args()
    guard()
    if args.stage == "setup":
        setup()
    elif args.stage == "games":
        if args.steam:
            secret(GAMES, "steam-lab", ["password"])
        for sid in SERVERS:
            game(sid, args.steam)
    elif args.stage == "webhook":
        webhook()
    else:
        settings(args.steam)
        api()
        router("control")
        router("relay")


if __name__ == "__main__":
    main()
