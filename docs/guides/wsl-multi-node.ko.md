# WSL 멀티 노드 직접 구성

> 서버를 설치해 쓰려는 분은 [설치 매뉴얼](../../manual/ko/install.md)을 보세요. 이 문서는 설치 스크립트가 하는 일을 단계별로 직접 해 보려는 개발자용입니다.

[싱글 노드 매뉴얼](wsl-single-node.ko.md)을 11단계까지 마친 클러스터에 두 번째 WSL 배포판을 노드로 추가하고, 노드마다 Playit 에이전트를 하나씩 둡니다.

```text
Playit 터널 A → playit-agent   [노드 1] ─┐   ┌─ 릴레이 [노드 1] ─┐   ┌─ factory [노드 1]
                                        ├───┤                 ├───┤
Playit 터널 B → playit-agent-2 [노드 2] ─┘   └─ 릴레이 [노드 2] ─┘   └─ second  [노드 1]
```

## 지원 범위

2026-12-24에 Ubuntu 24.04, astroctl 0.2.0, 서비스 이미지 v0.1.0과 이전 게임 이미지로 확인했습니다. 이후 버전과 Ubuntu 26.04에서는 노드 2대를 확인하지 않았습니다.

| 항목 | 상태 |
| --- | --- |
| 두 노드 `Ready`, 노드 간 Pod와 Service 통신 | 검증 |
| 노드별 에이전트와 릴레이 배치 | 검증 |
| 노드 2의 에이전트를 거친 실제 게임 접속 | 검증 |
| WSL 재시작 후 두 노드, 릴레이, 에이전트 복구 | 검증. 노드 2를 먼저 켜도 복구됩니다. 두 배포판을 모두 [계속 켜 두어야](wsl-single-node.ko.md#wsl을-계속-켜-두기) 합니다. |
| 노드 장애 시 게임 자동 이전 | **미지원.** 월드는 `local-path`에 저장되어 노드 1을 벗어날 수 없습니다. [진행 상황](https://github.com/astroneer-cluster/astroneeer-cluster/issues/42) |

두 배포판은 같은 PC에서 돌기 때문에 PC나 WSL이 멈추면 두 노드가 함께 멈춥니다. 고가용성이 아니라 다중 노드 동작을 시험하는 구성입니다.

## 왜 별도 네트워크가 필요한가

한 PC의 WSL 2 배포판은 네트워크 네임스페이스를 공유합니다. 그대로 두 번째 K3s를 켜면 kubelet 포트와 CNI가 충돌합니다. 그래서 노드 2의 K3s만 별도 네임스페이스에서 실행하고 브리지로 연결합니다.

| 노드 | 배포판 예시 | 주소 | K3s 역할 |
| --- | --- | --- | --- |
| 1 | `node-1` | `10.77.0.1` | server |
| 2 | `node-2` | `10.77.0.2` | agent |

`node-1`, `node-2`는 각 배포판의 `hostname` 출력으로 바꾸세요. 아래 명령은 `/etc/rancher/k3s/config.yaml`을 새로 만듭니다. 이미 있는 파일이라면 먼저 백업하고 내용을 합치세요. `10.77.0.0/24`가 이미 쓰이고 있다면 다른 사설 대역을 고릅니다.

## 1. 노드 1에 브리지 만들기

브리지 MTU는 WSL의 `eth0`와 같게 맞춥니다. 검증 환경에서는 1280이었습니다.

```sh
sudo tee /usr/local/sbin/astro-bridge >/dev/null <<'SH'
#!/bin/sh
# Shared bridge between the WSL distributions, with NAT for the second node.
set -eu
PATH=/usr/local/sbin:/usr/sbin:/usr/bin:/sbin:/bin
mtu=$(cat /sys/class/net/eth0/mtu)
ip link show astro-br0 >/dev/null 2>&1 || ip link add astro-br0 type bridge
ip link set astro-br0 mtu "$mtu" up
ip addr replace 10.77.0.1/24 dev astro-br0
sysctl -qw net.ipv4.ip_forward=1
ipt=/var/lib/rancher/k3s/data/current/bin/aux/iptables
rule='POSTROUTING -s 10.77.0.0/24 ! -d 10.77.0.0/24 -o eth0 -j MASQUERADE'
$ipt -w -t nat -C $rule 2>/dev/null || $ipt -w -t nat -A $rule
SH
sudo chmod 755 /usr/local/sbin/astro-bridge
sudo tee /etc/systemd/system/astro-bridge.service >/dev/null <<'U'
[Unit]
Description=Bridge for the two-node Astroneer cluster
After=network-online.target
Wants=network-online.target
Before=k3s.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/astro-bridge

[Install]
WantedBy=multi-user.target
RequiredBy=k3s.service
U
sudo mkdir -p /etc/rancher/k3s
sudo tee /etc/rancher/k3s/config.yaml >/dev/null <<'Y'
node-ip: 10.77.0.1
flannel-iface: astro-br0
tls-san: [10.77.0.1]
Y
sudo systemctl daemon-reload
sudo systemctl enable --now astro-bridge.service
```

접속자가 없는지 확인하고 K3s를 재시작합니다. 게임 Pod는 유지되지만 API와 네트워크가 잠시 끊깁니다. 진행 중인 `astroctl ... --wait`가 있으면 끝난 뒤에 재시작하세요. 대기 명령이 503으로 실패할 수 있습니다.

```sh
astroctl players factory; astroctl players second
sudo systemctl restart k3s
kubectl --context astro-wsl get nodes -o wide      # INTERNAL-IP 10.77.0.1
```

## 2. 노드 2의 네트워크 만들기

노드 2 배포판에서 실행합니다.

```sh
sudo tee /usr/local/sbin/astro-node-net >/dev/null <<'SH'
#!/bin/sh
# Private network namespace for the K3s agent, attached to the shared bridge.
set -eu
PATH=/usr/sbin:/usr/bin:/sbin:/bin
ns=astro-node2
# The first node creates the bridge. Wait for it when this distribution starts first.
until ip link show astro-br0 >/dev/null 2>&1; do sleep 2; done
mtu=$(cat /sys/class/net/astro-br0/mtu)
ip netns list | grep -qw "$ns" || ip netns add "$ns"
if ! ip -n "$ns" link show eth0 >/dev/null 2>&1; then
  ip link add astro-n2 mtu "$mtu" type veth peer name eth0 mtu "$mtu" netns "$ns"
fi
ip link set astro-n2 master astro-br0 up
ip -n "$ns" link set lo up
ip -n "$ns" link set eth0 up
ip -n "$ns" addr replace 10.77.0.2/24 dev eth0
ip -n "$ns" route replace default via 10.77.0.1
SH
sudo chmod 755 /usr/local/sbin/astro-node-net
sudo tee /etc/systemd/system/astro-node-net.service >/dev/null <<'U'
[Unit]
Description=Network namespace for the second Astroneer node
After=network-online.target
Wants=network-online.target
Before=k3s-agent.service

[Service]
Type=oneshot
RemainAfterExit=yes
ExecStart=/usr/local/sbin/astro-node-net

[Install]
WantedBy=multi-user.target
U
sudo mkdir -p /etc/systemd/system/k3s-agent.service.d /etc/rancher/k3s
sudo tee /etc/systemd/system/k3s-agent.service.d/netns.conf >/dev/null <<'D'
[Unit]
Requires=astro-node-net.service
After=astro-node-net.service

[Service]
NetworkNamespacePath=/run/netns/astro-node2
D
sudo tee /etc/rancher/k3s/config.yaml >/dev/null <<'Y'
node-ip: 10.77.0.2
flannel-iface: eth0
Y
sudo systemctl daemon-reload
sudo systemctl enable --now astro-node-net.service
```

노드 2의 네임스페이스에서 노드 1의 API와 인터넷에 닿는지 확인합니다. 두 명령 모두 `401`이면 정상입니다. 인증 없이 연결만 확인했기 때문입니다.

```sh
sudo ip netns exec astro-node2 curl -sk -o /dev/null -w '%{http_code}\n' https://10.77.0.1:6443/healthz
sudo ip netns exec astro-node2 curl -4 -s -o /dev/null -w '%{http_code}\n' https://ghcr.io/v2/
```

## 3. 노드 2를 클러스터에 참여시키기

참여 토큰은 클러스터 전체에 접근할 수 있는 비밀입니다. 모든 배포판이 함께 쓰는 메모리 디스크 `/mnt/wsl`에 root만 읽을 수 있게 잠시 두었다가 옮깁니다.

```sh
# 노드 1
sudo install -m 600 -o root /var/lib/rancher/k3s/server/node-token /mnt/wsl/astro-join-token
# 노드 2
sudo install -D -m 600 -o root /mnt/wsl/astro-join-token /etc/rancher/node/join-token
sudo rm /mnt/wsl/astro-join-token
```

노드 2에서 노드 1과 **같은 버전**의 K3s를 설치합니다.

```sh
(umask 077; mkdir -p ~/.astroneer/setup) && cd ~/.astroneer/setup
curl -sfL https://get.k3s.io -o k3s-install.sh
sudo env INSTALL_K3S_VERSION='v1.35.5+k3s1' K3S_URL=https://10.77.0.1:6443 \
  K3S_TOKEN_FILE=/etc/rancher/node/join-token sh k3s-install.sh agent
```

노드 1에서 두 노드가 `Ready`인지 확인합니다.

```sh
kubectl --context astro-wsl get nodes -o wide
```

## 4. 노드마다 에이전트와 릴레이 배치

두 번째 에이전트의 키를 노드 1에 저장하고 Secret으로 등록합니다. 에이전트마다 키가 달라야 합니다.

```sh
(umask 077; read -rsp 'Playit key 2: ' k; printf %s "$k" > ~/.astroneer/setup/playit-agent-2.key); echo
kubectl --context astro-wsl -n astro-router create secret generic playit-agent-2 \
  --from-file=secret-key=$HOME/.astroneer/setup/playit-agent-2.key
mkdir -m 700 ~/.astroneer/site/cluster/deploy/k3s/overlays/site-nodes
cd ~/.astroneer/site/cluster/deploy/k3s/overlays/site-nodes
```

<details>
<summary><code>agent-2.yaml</code> 만들기 (펼쳐서 전체를 붙여 넣으세요)</summary>

```sh
cat > agent-2.yaml <<'YAML'
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: relay-from-playit-2
  namespace: astro-router
spec:
  podSelector:
    matchLabels: {app.kubernetes.io/name: astro-router-relay}
  policyTypes: [Ingress]
  ingress:
    - from:
        - podSelector:
            matchLabels: {app.kubernetes.io/name: playit-agent-2}
      ports:
        - {protocol: UDP, port: factory}
        - {protocol: UDP, port: second}
---
apiVersion: networking.k8s.io/v1
kind: NetworkPolicy
metadata:
  name: playit-2-egress
  namespace: astro-router
spec:
  podSelector:
    matchLabels: {app.kubernetes.io/name: playit-agent-2}
  policyTypes: [Egress]
  egress:
    - to:
        - podSelector:
            matchLabels: {app.kubernetes.io/name: astro-router-relay}
      ports:
        - {protocol: UDP, port: factory}
        - {protocol: UDP, port: second}
    - to:
        - namespaceSelector:
            matchLabels: {kubernetes.io/metadata.name: kube-system}
          podSelector:
            matchLabels: {k8s-app: kube-dns}
      ports:
        - {protocol: UDP, port: 53}
        - {protocol: TCP, port: 53}
    - to:
        - ipBlock:
            cidr: 0.0.0.0/0
            except: [0.0.0.0/8, 10.0.0.0/8, 100.64.0.0/10, 127.0.0.0/8, 169.254.0.0/16, 172.16.0.0/12, 192.168.0.0/16, 224.0.0.0/3]
      ports:
        - {protocol: TCP, port: 443}
        - {protocol: UDP}
---
apiVersion: apps/v1
kind: Deployment
metadata:
  name: playit-agent-2
  namespace: astro-router
spec:
  replicas: 1
  strategy: {type: Recreate}
  selector:
    matchLabels: {app.kubernetes.io/name: playit-agent-2}
  template:
    metadata:
      labels: {app.kubernetes.io/name: playit-agent-2}
    spec:
      nodeSelector: {kubernetes.io/hostname: "@NODE2@"}
      serviceAccountName: playit-agent
      automountServiceAccountToken: false
      enableServiceLinks: false
      securityContext:
        runAsUser: 1000
        runAsGroup: 1000
        runAsNonRoot: true
        fsGroup: 1000
        seccompProfile: {type: RuntimeDefault}
      containers:
        - name: agent
          image: ghcr.io/playit-cloud/playit-agent@sha256:aa410c5bc0df8228d32c41adcd20572e9702ba08fcabf55b40aeafac5c1d0958
          command: [/usr/local/bin/playitd]
          args:
            - --platform-docker
            - --secret-path=/etc/playit/secret-key
            - --socket-path=/run/playit/playit.sock
            - --cert-dir=/run/playit/certs
          securityContext:
            allowPrivilegeEscalation: false
            readOnlyRootFilesystem: true
            capabilities: {drop: [ALL]}
          volumeMounts:
            - {name: credential, mountPath: /etc/playit, readOnly: true}
            - {name: runtime, mountPath: /run/playit}
      volumes:
        - name: credential
          secret:
            secretName: playit-agent-2
            defaultMode: 0440
            items: [{key: secret-key, path: secret-key}]
        - name: runtime
          emptyDir: {medium: Memory, sizeLimit: 16Mi}
YAML
```

</details>

```sh
cat > kustomization.yaml <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../site-two
  - agent-2.yaml
replicas:
  - {name: astro-router-relay, count: 2}
patches:
  - target: {kind: Deployment, name: playit-agent$, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/template/spec/nodeSelector, value: {kubernetes.io/hostname: "@NODE1@"}}
  - target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
    patch: |-
      - op: add
        path: /spec/template/spec/affinity
        value:
          podAntiAffinity:
            requiredDuringSchedulingIgnoredDuringExecution:
              - labelSelector:
                  matchLabels: {app.kubernetes.io/name: astro-router-relay}
                topologyKey: kubernetes.io/hostname
YAML
sed -i 's/@NODE1@/node-1/; s/@NODE2@/node-2/' agent-2.yaml kustomization.yaml
```

실행 중인 게임이 꺼지지 않도록 StatefulSet을 빼고 적용합니다. 릴레이와 에이전트가 재시작되므로 접속자가 없을 때 진행합니다.

```sh
kubectl kustomize . > ~/.astroneer/setup/nodes.yaml
awk 'BEGIN{RS="---\n"; ORS="---\n"} !/\nkind: StatefulSet\n/' \
  ~/.astroneer/setup/nodes.yaml > ~/.astroneer/setup/nodes-apply.yaml
kubectl --context astro-wsl apply -f ~/.astroneer/setup/nodes-apply.yaml
for d in astro-router-relay playit-agent playit-agent-2; do
  kubectl --context astro-wsl -n astro-router rollout status deploy/$d --timeout=120s
done
kubectl --context astro-wsl -n astro-router get pods -o wide
kubectl --context astro-wsl -n astro-router logs deploy/playit-agent-2 --tail=20
```

릴레이가 노드마다 하나씩, `playit-agent`는 노드 1, `playit-agent-2`는 노드 2에 있어야 합니다. 두 번째 에이전트 로그의 `tunnel_count`가 0이면 아직 이 에이전트를 거치는 접속이 없습니다. Playit 대시보드에서 `second` 터널의 에이전트를 두 번째 에이전트로 바꾸세요. 주소와 포트는 그대로 둡니다.

## 5. 노드별 접속 경로 확인

터널을 옮기면 에이전트를 재시작하지 않아도 바로 반영됩니다. 각 에이전트의 마지막 `tunnel_count`가 1인지 확인합니다.

```sh
for a in playit-agent playit-agent-2; do
  kubectl --context astro-wsl -n astro-router logs deploy/$a | grep tunnel_count | tail -1
done
```

두 공인 주소에 [외부 UDP 확인 명령](wsl-single-node.ko.md#9-외부-udp-확인)을 각각 실행한 뒤, 게임에서 두 서버에 차례로 접속합니다. 검증 환경에서는 두 주소 모두 15/15로 응답했고, 두 서버에 모두 입장했습니다. `second`의 패킷은 노드 2의 에이전트에서만 관찰됐습니다.

## 문제 해결

| 관찰 | 원인과 조치 |
| --- | --- |
| 노드 2의 `astro-node-net`이 `activating`에서 멈춤 | 노드 1의 브리지를 기다리는 중입니다. 노드 1 배포판을 켜면 이어서 진행됩니다. |
| 노드 2가 `NotReady` | `sudo journalctl -u k3s-agent -n 50`과 2단계의 연결 확인을 다시 봅니다. |
| 릴레이 하나가 `Pending` | 노드마다 하나만 배치되도록 지정했습니다. 노드 2가 `Ready`인지 확인합니다. |
| 게임이 노드 2로 옮겨지지 않음 | 정상입니다. 월드 PVC가 노드 1에 있습니다. |
