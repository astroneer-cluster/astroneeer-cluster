# WSL 싱글 노드: K3s 설치부터 게임 접속까지

Windows 11의 WSL 2 Ubuntu 한 대에 K3s를 설치하고 Playit 터널로 Steam 클라이언트가 접속하는 과정입니다. 한 번에 설치하려면 [Ubuntu 설치 매뉴얼](ubuntu-setup.ko.md)의 스크립트를 쓰고, 단계별로 직접 구성하려면 이 문서를 따르세요. 두 대로 확장하려면 [멀티 노드 매뉴얼](wsl-multi-node.ko.md)을 이어서 보세요.

```text
Steam 클라이언트
  → Playit 공인 주소 192.0.2.55:35769/UDP
  → playit-agent Pod → factory-relay 10.43.0.77:35769 → 릴레이 Pod   [astro-router]
  → factory-game Service → 게임 Pod:35769                            [astro-servers]

운영자 → https://astro.example.test/api → Traefik → astro-api → 제어기 → 게임 시작·중지
```

## 검증 환경

| 항목 | 값 |
| --- | --- |
| Windows, WSL | Windows 11 Pro 26200, WSL 3.0.5 |
| 배포판 | Ubuntu 24.04.5 LTS, systemd 사용 |
| K3s | v1.35.5+k3s1 |
| Node.js, astroctl | 24.24.0, 0.2.0 |
| 서비스 이미지 | astro-api, astro-router, astro-checker v0.1.0 |

| 확인 항목 | 상태 |
| --- | --- |
| 설치, HTTPS 관리, 외부 UDP, PlayFab 등록 | 검증 |
| Steam 클라이언트 접속 | 검증 (`factory`, `second`) |
| 저장 후 재시작해도 건축물 유지 | 검증 (`factory`) |
| WSL 재시작 후 자동 복구 | 검증 (astroctl 0.2.0으로 만든 사이트는 5단계의 두 번째 명령 필요) |
| 새 배포판에서 이 문서만으로 재현 | 미검증. 같은 구성을 만드는 [설치 스크립트](ubuntu-setup.ko.md)는 빈 Ubuntu에서 검증 |

이 문서의 값은 예시입니다. 아래 네 값을 자신의 환경에 맞게 바꾸세요.

| 예시 | 의미 |
| --- | --- |
| `192.0.2.55` | Playit 터널의 공인 IPv4 |
| `35769` | Playit이 할당한 UDP 포트 |
| `10.43.0.77` | 릴레이 Service에 예약할 클러스터 내부 주소 |
| `astro.example.test` | 관리 API 호스트 이름 |

## 1. WSL 확인

PowerShell에서 배포판이 WSL 2인지 확인하고 접속합니다. 이후 명령은 따로 표시하지 않으면 모두 Ubuntu에서 실행합니다.

```powershell
wsl.exe --list --verbose
wsl.exe -d Ubuntu-24.04 --cd ~
```

```sh
ps -p 1 -o comm=                # systemd
stat -fc %T /sys/fs/cgroup      # cgroup2fs
```

`systemd`가 나오지 않으면 `/etc/wsl.conf`에 아래 내용을 넣고 PowerShell에서 `wsl.exe --terminate <배포판>`을 실행한 뒤 다시 접속합니다. `generateHosts=false`는 8단계에서 추가할 호스트 이름이 재시작 후에도 남게 합니다.

```ini
[boot]
systemd=true

[network]
generateHosts=false
```

> 한 PC의 WSL 2 배포판은 모두 같은 네트워크와 IP를 씁니다. 두 배포판에서 K3s를 동시에 켜면 포트와 CNI가 충돌합니다. 다른 배포판의 K3s는 먼저 `sudo k3s-killall.sh`로 내리세요.

## 2. K3s 설치

이 매뉴얼에서 만드는 파일은 `~/.astroneer`에 모읍니다. 이전 매뉴얼대로 `~/astro-setup`, `~/astro-pki`, `~/astro-site`, `~/astro-backup`을 만들었다면 새 경로로 옮긴 뒤 [8단계](#8-배포와-https-확인)의 `astroctl auth login`을 다시 실행하세요.

```sh
(umask 077; mkdir -p ~/.astroneer)
for d in setup pki site backup; do mv -nT ~/astro-$d ~/.astroneer/$d; done
```

설치 스크립트를 받아 내용을 확인한 뒤 버전을 고정해 실행합니다.

```sh
(umask 077; mkdir -p ~/.astroneer/setup ~/.astroneer/storage) && cd ~/.astroneer/setup
sudo mkdir -p /etc/rancher/k3s/config.yaml.d
echo "default-local-storage-path: $HOME/.astroneer/storage" | sudo tee /etc/rancher/k3s/config.yaml.d/astro-storage.yaml
curl -sfL https://get.k3s.io -o k3s-install.sh
less k3s-install.sh
sudo env INSTALL_K3S_VERSION='v1.35.5+k3s1' sh k3s-install.sh server
```

`astro-storage.yaml`은 월드를 `~/.astroneer/storage`에 저장하게 합니다. 이미 만든 월드의 위치는 바뀌지 않습니다.

관리자 kubeconfig를 본인만 읽을 수 있게 복사하고 컨텍스트 이름을 정합니다. 다른 클러스터의 설정 파일이 이미 있으면 이름을 바꿔 보관합니다.

```sh
mkdir -p ~/.kube
[ ! -e ~/.kube/config ] || mv ~/.kube/config ~/.kube/config.$(date +%Y%m%d-%H%M%S).bak
sudo cat /etc/rancher/k3s/k3s.yaml | (umask 077; cat > ~/.kube/config)
echo 'export KUBECONFIG=~/.kube/config' >> ~/.bashrc
export KUBECONFIG=~/.kube/config
kubectl config rename-context default astro-wsl
kubectl --context astro-wsl get nodes
kubectl --context astro-wsl -n kube-system get pods
```

노드가 `Ready`이고 `coredns`, `local-path-provisioner`, `metrics-server`, `traefik`이 `Running`이면 됩니다. 첫 설치에서는 이미지를 받느라 약 2분이 걸렸습니다. 그 사이의 `ContainerCreating`과 `subnet.env: no such file` 경고는 자동으로 해소됐습니다.

## 3. Node.js와 astroctl 설치

Ubuntu 24.04의 기본 Node.js는 버전이 낮습니다. 공식 배포본을 받아 체크섬을 확인하고 설치합니다.

```sh
cd ~/.astroneer/setup
base=https://nodejs.org/dist/latest-v24.x
curl -fsS "$base/SHASUMS256.txt" -o SHASUMS256.txt
f=$(awk '/linux-x64\.tar\.xz$/{print $2}' SHASUMS256.txt)
curl -fsS "$base/$f" -o "$f"
grep " $f\$" SHASUMS256.txt | sha256sum -c -
sudo tar -xJf "$f" -C /usr/local --strip-components=1 --no-same-owner
sudo npm install -g @mirolab/astroctl@0.10.0
echo "export ASTROCTL_LANG=ko" >> ~/.bashrc   # 한국어로 표시
export ASTROCTL_LANG=ko
astroctl --version
astroctl doctor --context astro-wsl
```

`doctor`는 시스템 Pod가 준비되는 동안 종료 코드 1을 반환합니다. `점검 필요` 목록이 비워질 때까지 기다렸다가 다시 실행하세요. `Astroneer 미설치`는 이 시점에 정상입니다.

## 4. Playit 터널 준비

[Playit 대시보드](https://playit.gg/account/tunnels)에서 에이전트에 **UDP 터널**을 만들고 다음과 같이 설정합니다.

| 항목 | 값 |
| --- | --- |
| Port type, Port count | UDP, 1 |
| Local IP | `10.43.0.77`. K3s 기본 Service 대역 `10.43.0.0/16`에서 비어 있는 주소 |
| Local port | Playit이 할당한 공개 포트와 **같은 번호** |
| PROXY protocol | 끔 |
| Firewall | 접속할 사람의 공인 IP만 허용 |

공인 IPv4는 터널 도메인을 조회해 얻습니다. 포트 번호는 모든 구간에서 같아야 합니다. 게임이 이 번호를 그대로 PlayFab에 등록하기 때문입니다.

```powershell
Resolve-DnsName <터널-이름>.tun.ply.gg -Type A
```

에이전트 하나의 키는 한 곳에서만 실행하세요. 접속할 PC의 공인 IP는 그 PC에서 `curl.exe -4 https://api.ipify.org`로 확인합니다.

키는 본인만 읽을 수 있는 파일에 줄바꿈 없이 저장합니다. 입력한 내용은 화면과 셸 기록에 남지 않습니다.

```sh
(umask 077; read -rsp 'Playit key: ' k; printf %s "$k" > ~/.astroneer/setup/playit-agent.key); echo
stat -c '%a %s' ~/.astroneer/setup/playit-agent.key      # 600 64
```

## 5. 사이트 파일 준비

```sh
astroctl cluster install --home ~/.astroneer/site --ingress playit \
  --public-ip 192.0.2.55 --public-port 35769 --origin-ip 10.43.0.77
cd ~/.astroneer/site/cluster
site=deploy/k3s/overlays/site
```

생성된 파일은 `astro-api:local` 같은 자리표시자 이미지를 씁니다. 공개된 v0.2.0 이미지로 바꿉니다.

```sh
cat >> "$site/kustomization.yaml" <<'YAML'
images:
  - name: astro-api
    newName: ghcr.io/astroneer-cluster/astro-api
    digest: sha256:37fc9b74214e5fd4772286fabf45c6b848e441dca3e0d8757555b0cfb3e0cf29
  - name: astro-router
    newName: ghcr.io/astroneer-cluster/astro-router
    digest: sha256:de774d1b33ee499a73a13c1090241739e4d1c46d26239face4cb1886627d9046
  - name: astro-checker
    newName: ghcr.io/astroneer-cluster/astro-checker
    digest: sha256:7cc15aaa3ac55abbb5d7c5e28b334373b739736a95ce8e1dac33da9c0bf7febc
YAML
sed -i '/^patches:/r /dev/stdin' "$site/kustomization.yaml" <<'YAML'
  - target: {kind: StatefulSet, name: factory|second, namespace: astro-servers}
    patch: |-
      - {op: test, path: /spec/template/spec/initContainers/1/name, value: stage-stop}
      - op: replace
        path: /spec/template/spec/initContainers/1/command/2
        value: cp -f "$(command -v deno)" /hook/deno && chmod 0555 /hook/deno
YAML
kubectl kustomize "$site" | grep 'image:' | sort | uniq -c
```

두 번째 명령은 WSL을 재시작한 뒤 게임 Pod가 `cp: cannot create regular file '/hook/deno'` 오류로 멈추는 문제를 막습니다. astroctl 0.2.0 이하로 만든 배포 파일에 필요합니다. 0.2.1부터는 [수정된 템플릿](https://github.com/astroneer-cluster/astroneeer-cluster/issues/62)이 들어 있어 생략해도 됩니다. 실행해도 결과는 같습니다. 출력에 `:local`이 남아 있지 않은지 확인합니다. 주소를 잘못 입력했다면 파일을 고치지 말고 새 `--home` 경로에서 다시 만드세요.

## 6. 인증서와 토큰 만들기

서비스 사이의 통신은 서로 인증서를 확인합니다. 용도마다 다른 인증 기관(CA)을 써야 한 곳의 키가 다른 곳에서 통하지 않습니다.

<details>
<summary><code>pki.sh</code> 만들기 (펼쳐서 전체를 붙여 넣으세요)</summary>

```sh
cat > ~/.astroneer/setup/pki.sh <<'EOF'
#!/usr/bin/env bash
# Usage: pki.sh OUTPUT_DIR HOSTNAME
set -euo pipefail
umask 077
out=$1; host=$2
[ -e "$out" ] && { echo "이미 존재합니다: $out" >&2; exit 1; }
mkdir -p "$out"; cd "$out"
ca() {  # name
  openssl req -x509 -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 -days 825 \
    -subj "/CN=astro-$1" -keyout "$1.key" -out "$1.crt" \
    -addext 'basicConstraints=critical,CA:TRUE,pathlen:0' \
    -addext 'keyUsage=critical,keyCertSign,cRLSign' 2>/dev/null
}
leaf() {  # name ca serverAuth|clientAuth dns-name
  openssl req -newkey ec -pkeyopt ec_paramgen_curve:P-256 -nodes -sha256 \
    -subj "/CN=$1" -keyout "$1.key" -out "$1.csr" 2>/dev/null
  openssl x509 -req -in "$1.csr" -CA "$2.crt" -CAkey "$2.key" -CAcreateserial -sha256 -days 397 \
    -out "$1.crt" -extfile <(printf '%s\n' 'basicConstraints=critical,CA:FALSE' \
      'keyUsage=critical,digitalSignature' "extendedKeyUsage=$3" "subjectAltName=DNS:$4") 2>/dev/null
  openssl verify -CAfile "$2.crt" "$1.crt"
  rm "$1.csr"
}
for name in checker-server-ca control-server-ca ingress-ca \
            health-client-ca management-client-ca control-client-ca; do ca "$name"; done
leaf factory-checker    checker-server-ca    serverAuth factory-checker.astro-servers.svc
leaf second-checker     checker-server-ca    serverAuth second-checker.astro-servers.svc
leaf router-control     control-server-ca    serverAuth astro-router-control.astro-router.svc
leaf ingress            ingress-ca           serverAuth "$host"
leaf router-health      health-client-ca     clientAuth astro-router-control
leaf api-management     management-client-ca clientAuth astro-api
leaf api-control        control-client-ca    clientAuth astro-api
openssl rand -hex 32 | tr -d '\n' > operator.token
openssl rand -hex 32 | tr -d '\n' > viewer.token
EOF
```

</details>

```sh
bash ~/.astroneer/setup/pki.sh ~/.astroneer/pki astro.example.test
```

인증서 7개가 모두 `OK`로 나와야 합니다. `~/.astroneer/pki`에는 개인 키가 들어 있으므로 Git이나 공유 폴더에 두지 마세요. 서버 인증서는 397일 뒤 만료됩니다.

## 7. 초기 상태와 Secret 등록

<details>
<summary><code>secrets.sh</code> 만들기 (펼쳐서 전체를 붙여 넣으세요)</summary>

```sh
cat > ~/.astroneer/setup/secrets.sh <<'EOF'
#!/usr/bin/env bash
# Usage: secrets.sh PKI_DIR CONTEXT
set -euo pipefail
cd "$1"; ctx=$2
secret() { ns=$1; name=$2; shift 2; kubectl --context "$ctx" -n "$ns" create secret generic "$name" "$@"; }
for s in factory second; do
  secret astro-servers "$s-checker-health-tls" --from-file=tls.crt="$s-checker.crt" \
    --from-file=tls.key="$s-checker.key" --from-file=client-ca.crt=health-client-ca.crt
done
secret astro-servers checker-management-client-ca --from-file=client-ca.crt=management-client-ca.crt
secret astro-router astro-api-checker-client --from-file=tls.crt=api-management.crt \
  --from-file=tls.key=api-management.key --from-file=ca.crt=checker-server-ca.crt
secret astro-router astro-router-checker-client --from-file=tls.crt=router-health.crt \
  --from-file=tls.key=router-health.key --from-file=ca.crt=checker-server-ca.crt
secret astro-router astro-router-control-tls --from-file=tls.crt=router-control.crt \
  --from-file=tls.key=router-control.key --from-file=client-ca.crt=control-client-ca.crt
secret astro-router astro-api-control-client --from-file=tls.crt=api-control.crt \
  --from-file=tls.key=api-control.key --from-file=ca.crt=control-server-ca.crt
secret astro-router astro-api-tokens --from-file=operator=operator.token --from-file=viewer=viewer.token
kubectl --context "$ctx" -n astro-router create secret tls astro-api-ingress-tls \
  --cert=ingress.crt --key=ingress.key
EOF
```

</details>

```sh
cd ~/.astroneer/site/cluster
kubectl --context astro-wsl apply -f deploy/k3s/base/namespaces.yaml
astroctl cluster bootstrap --context astro-wsl --home ~/.astroneer/site            # 계획만 표시
astroctl cluster bootstrap --context astro-wsl --home ~/.astroneer/site --apply
bash ~/.astroneer/setup/secrets.sh ~/.astroneer/pki astro-wsl
astroctl playit setup --context astro-wsl --secret-file ~/.astroneer/setup/playit-agent.key --apply
```

`bootstrap`은 `astro-router-state-factory`와 `astro-router-state-second`를 `created`로, `playit setup`은 `"created": true`로 표시합니다.

## 8. 배포와 HTTPS 확인

```sh
kubectl --context astro-wsl apply --dry-run=server -k "$site"
kubectl --context astro-wsl apply -k "$site"
for d in astro-api astro-router-control astro-router-relay playit-agent; do
  kubectl --context astro-wsl -n astro-router rollout status deploy/$d --timeout=120s
done
```

> 게임을 시작한 뒤에는 이 `apply -k`를 다시 실행하지 마세요. 두 게임의 복제본 수가 0으로 돌아가 서버가 꺼집니다.

호스트 이름을 등록하고 로그인합니다.

```sh
echo '127.0.0.1 astro.example.test' | sudo tee -a /etc/hosts
astroctl auth login --url https://astro.example.test \
  --token-file ~/.astroneer/pki/operator.token --ca ~/.astroneer/pki/ingress-ca.crt
astroctl list
astroctl status factory
```

`operator`는 `factory`와 `second`에 `operate` 권한이 있습니다. 게임이 꺼져 있으면 `status`는 `HTTP 503`을 반환합니다. 이 시점에는 정상입니다.

## 9. 외부 UDP 확인

게임을 켜기 전에 임시 에코 서버로 공인 주소까지의 왕복을 확인합니다. 접속 문제가 생겼을 때 네트워크와 게임 중 어느 쪽이 원인인지 구분할 수 있습니다.

```sh
cat > ~/.astroneer/setup/udp-echo.yaml <<'YAML'
apiVersion: v1
kind: Pod
metadata:
  name: udp-echo
  namespace: astro-servers
  labels: {app.kubernetes.io/name: astroneer-game, app.kubernetes.io/instance: factory}
spec:
  automountServiceAccountToken: false
  terminationGracePeriodSeconds: 1
  securityContext: {runAsUser: 1000, runAsGroup: 1000, runAsNonRoot: true, seccompProfile: {type: RuntimeDefault}}
  containers:
    - name: echo
      image: docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
      command: [node, -e, "const s=require('dgram').createSocket('udp4');s.on('message',(m,r)=>{console.log(r.address,m.toString());s.send('factory:'+m,r.port,r.address)});s.bind(35769)"]
      ports: [{name: game, containerPort: 35769, protocol: UDP}]
      securityContext: {allowPrivilegeEscalation: false, readOnlyRootFilesystem: true, capabilities: {drop: [ALL]}}
YAML
kubectl --context astro-wsl apply -f ~/.astroneer/setup/udp-echo.yaml
kubectl --context astro-wsl -n astro-servers wait --for=condition=Ready pod/udp-echo --timeout=60s
```

Windows PowerShell에서 공인 주소로 보냅니다.

```powershell
$u = New-Object System.Net.Sockets.UdpClient; $u.Client.ReceiveTimeout = 2500
$u.Connect('192.0.2.55', 35769); $n = 0
1..20 | ForEach-Object { $b = [Text.Encoding]::ASCII.GetBytes("probe-$_"); [void]$u.Send($b, $b.Length); Start-Sleep -Milliseconds 100 }
try { while ($true) { $ep = New-Object System.Net.IPEndPoint ([Net.IPAddress]::Any, 0); [void]$u.Receive([ref]$ep); $n++ } } catch {}
$u.Close(); "replies: $n/20"
```

정상이면 `replies: 20/20`에 가깝게 나옵니다. 같은 명령은 게임이 켜진 뒤에도 쓸 수 있습니다. 게임 서버도 이 패킷에 응답합니다.

응답이 0이면 [외부 UDP 문제 해결](#외부-udp-응답이-0일-때)을 따라 구간을 나눠 확인합니다. 확인이 끝나면 **게임을 켜기 전에 에코 서버를 지웁니다.** 남아 있으면 게임 트래픽의 일부를 가로챕니다.

```sh
kubectl --context astro-wsl -n astro-servers delete pod udp-echo
```

## 10. 게임 시작

```sh
astroctl start factory --key factory-first-start --wait --timeout 1500
astroctl status factory
```

첫 시작은 Steam에서 서버 파일을 받으므로 더 오래 걸립니다. 검증 환경에서는 명령을 실행한 뒤 PlayFab 등록까지 약 2분이 걸렸습니다. 진행 상황은 다른 터미널에서 봅니다.

```sh
kubectl --context astro-wsl -n astro-servers logs factory-0 -c game -f
```

| 로그 또는 상태 | 의미 |
| --- | --- |
| `Updating Astroneer Dedicated Server app from Steam...` | 서버 파일을 받는 중 |
| `Waiting for registration...` | 게임이 떴고 PlayFab 등록을 기다리는 중 |
| `Dedicated Server ready! Took 28.74 seconds to register` | PlayFab 등록 완료 |
| `status`의 `local.state: ready` | UDP 바인딩, RCON, 월드 로딩 확인 완료 |
| `status`의 `external.state: unknown` | 외부 접속은 자동으로 확인하지 않습니다. 정상입니다. |
| `keyboard-input-thread/ERROR ... EOF` | 터미널 없이 실행할 때 나오는 메시지입니다. 무시해도 됩니다. |

월드는 PVC `saved-factory-0`에 저장됩니다. 초기 설정에는 접속 암호가 없으므로 Playit 방화벽의 허용 목록을 유지하세요.

## 11. 두 번째 서버 추가

`second`는 별도의 터널, 포트, PVC를 씁니다. 4단계와 같은 방법으로 같은 에이전트에 UDP 터널을 하나 더 만들고, Local IP에는 비어 있는 다른 주소를 지정합니다. 아래 예시는 `192.0.2.56:35770`과 `10.43.0.78`을 씁니다.

<details>
<summary><code>two-servers.sh</code> 만들기 (펼쳐서 전체를 붙여 넣으세요)</summary>

```sh
cat > ~/.astroneer/setup/two-servers.sh <<'SCRIPT'
#!/usr/bin/env bash
# Usage: two-servers.sh CLUSTER_DIR PUBLIC_IP PUBLIC_PORT ORIGIN_IP
# Creates overlays/site-two, which extends overlays/site with the second game.
set -euo pipefail
base=$1/deploy/k3s/overlays; ip=$2 port=$3 origin=$4
[ -e "$base/site-two" ] && { echo "이미 존재합니다: $base/site-two" >&2; exit 1; }
mkdir -m 700 "$base/site-two"
node - "$base" "$ip" "$port" <<'JS'
const fs = require('fs'), [base, ip, port] = process.argv.slice(2)
const data = JSON.parse(fs.readFileSync(base + '/site/registry.json', 'utf8'))
const [factory, second] = ['factory', 'second'].map((id) => data.servers.find((s) => s.server_id === id))
if (factory.listener_port === Number(port)) throw Error('두 서버의 포트가 같습니다.')
Object.assign(second, { endpoint: ip + ':' + port, listener_port: Number(port), game_service_port: Number(port) })
fs.writeFileSync(base + '/site-two/registry.json', JSON.stringify(data, null, 2) + '\n')
JS
sed -e "s/@IP@/$ip/; s/@PORT@/$port/; s/@ORIGIN@/$origin/" > "$base/site-two/kustomization.yaml" <<'YAML'
apiVersion: kustomize.config.k8s.io/v1beta1
kind: Kustomization
resources:
  - ../site
configMapGenerator:
  - name: astro-router-registry
    namespace: astro-router
    behavior: merge
    files: [registry.json]
patches:
  - target: {kind: Service, name: second-relay, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/clusterIP, value: @ORIGIN@}
  - target: {kind: Service, name: second-(relay|game)}
    patch: |-
      - {op: replace, path: /spec/ports/0/port, value: @PORT@}
  - target: {kind: Deployment, name: astro-router-relay, namespace: astro-router}
    patch: |-
      - {op: test, path: /spec/template/spec/containers/0/ports/1/name, value: second}
      - {op: replace, path: /spec/template/spec/containers/0/ports/1/containerPort, value: @PORT@}
  - target: {kind: NetworkPolicy, name: relay-from-playit, namespace: astro-router}
    patch: |-
      - {op: add, path: /spec/ingress/0/ports/-, value: {protocol: UDP, port: second}}
  - target: {kind: NetworkPolicy, name: playit-egress, namespace: astro-router}
    patch: |-
      - {op: test, path: /spec/egress/0/ports/0/port, value: factory}
      - {op: add, path: /spec/egress/0/ports/-, value: {protocol: UDP, port: second}}
  - target: {kind: StatefulSet, name: second, namespace: astro-servers}
    patch: |-
      - op: add
        path: /spec/template/spec/initContainers/-
        value:
          name: configure-game
          image: docker.io/library/node@sha256:57701ab7c5e907b8a28c043c4ae5dad66156fc2016bc05602f07d688cf2c0202
          command: [node, /config/configure-game.ts]
          args: [--config-dir, /saved/Config/WindowsServer, --public-ip, "@IP@", --public-port, "@PORT@"]
          securityContext:
            runAsUser: 1000
            runAsGroup: 1000
            readOnlyRootFilesystem: true
            allowPrivilegeEscalation: false
            capabilities: {drop: [ALL]}
          volumeMounts:
            - {name: saved, mountPath: /saved, subPath: world}
            - {name: playit-game-config, mountPath: /config, readOnly: true}
  - patch: |-
      apiVersion: apps/v1
      kind: StatefulSet
      metadata: {name: second, namespace: astro-servers}
      spec:
        template:
          spec:
            containers:
              - name: game
                env:
                  - {name: CREATE_LAUNCHER_CONFIG, value: "false"}
                command: [/bin/bash, -ec]
                args:
                  - |
                    cp /config/launcher.toml /astrotux/launcher.toml
                    exec /entrypoint.sh
                volumeMounts:
                  - {name: playit-game-config, mountPath: /config, readOnly: true}
                ports:
                  - $patch: replace
                  - {name: game, protocol: UDP, containerPort: @PORT@}
            volumes:
              - name: playit-game-config
                configMap: {name: playit-game-config-v3}
YAML
SCRIPT
```

</details>

```sh
cd ~/.astroneer/site/cluster
bash ~/.astroneer/setup/two-servers.sh ~/.astroneer/site/cluster 192.0.2.56 35770 10.43.0.78
two=deploy/k3s/overlays/site-two
kubectl kustomize "$two" > ~/.astroneer/setup/two.yaml
```

`factory`가 실행 중이면 그 StatefulSet을 빼고 적용합니다. 전체를 적용하면 `factory`가 꺼집니다. `second-relay`는 내부 주소를 바꿀 수 없으므로 지우고 다시 만듭니다. 제어기와 릴레이가 재시작되는 동안 접속이 잠시 끊기므로 접속자가 없을 때 진행하세요.

```sh
astroctl players factory      # []
awk 'BEGIN{RS="---\n"; ORS="---\n"} !(/\nkind: StatefulSet\n/ && /\n  name: factory\n/)' \
  ~/.astroneer/setup/two.yaml > ~/.astroneer/setup/two-apply.yaml
kubectl --context astro-wsl -n astro-router delete service second-relay
kubectl --context astro-wsl apply -f ~/.astroneer/setup/two-apply.yaml
kubectl --context astro-wsl -n astro-router rollout status deploy/astro-router-control
kubectl --context astro-wsl -n astro-router rollout status deploy/astro-router-relay
astroctl start second --key second-first-start --wait --timeout 1500
astroctl status second
```

처음부터 두 대를 만들 때는 8단계 전에 이 스크립트를 실행하고 `site=deploy/k3s/overlays/site-two`로 바꿔 배포하면 됩니다. 이때는 `second-relay`를 지울 필요가 없습니다.

## 12. 게임 접속

Steam의 **보기 → 게임 서버 → 즐겨찾기**에 `192.0.2.55:35769`를 추가하고 접속합니다. 서버와 클라이언트의 게임 버전이 같아야 합니다. 서버 버전은 `astroctl status factory`의 `build`에서 확인합니다.

입장했는지는 서버에서도 확인합니다.

```sh
astroctl players factory
kubectl --context astro-wsl -n astro-servers logs factory-0 -c game --tail=20
```

`Player '...' joined the game` 로그가 나오고 `players`에 접속자가 표시되면 성공입니다. 접속자가 있는 동안 `average_fps`는 약 30, 없을 때는 약 3이었습니다. 접속자가 없을 때 낮은 값은 장애가 아닙니다.

### 관리자 등록

astroctl 0.7.0부터 Steam 프로필의 URL이나 17자리 번호로 관리자를 등록할 수 있습니다. 서버를 다시 시작하므로 접속자가 없을 때 실행하세요. `--apply`를 빼면 진행 순서만 보여 줍니다.

```sh
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context astro-wsl --apply
```

등록한 사람이 접속한 뒤 게임 메뉴에 **Server Admin**이 보이는지 확인하세요. 검증 환경에서는 재시작을 포함해 2분이 걸렸습니다.

## 13. 저장, 백업, 재시작

월드를 저장하고 백업합니다. `backup`은 astroctl 0.7.0부터 파일로 백업하며, 실행 중인 게임을 멈추지 않습니다.

```sh
astroctl backup factory --context astro-wsl      # ~/.astroneer/backup/factory-날짜-시각.tar.gz
astroctl saves factory
```

백업에서 되돌리려면 접속자가 모두 나간 뒤 실행합니다. `--apply`를 빼면 복원할 내용만 보여 줍니다.

```sh
astroctl restore factory --context astro-wsl --file ~/.astroneer/backup/<파일 이름> --apply
```

`astroctl save`만 실행하면 `unknown · save_could_be_automatic`과 종료 코드 1을 반환할 수 있습니다. 새 저장 파일은 생겼지만 명령과 자동 저장 중 어느 쪽이 만들었는지 구분할 수 없다는 뜻이며, 이미 저장한 적이 있는 월드에서는 항상 이렇게 나옵니다. `saves`의 `date`가 명령을 실행한 시각 이후인지 확인하세요. 이 시각은 UTC입니다.

```sh
astroctl stop factory --wait
astroctl start factory --wait --timeout 1500
astroctl saves factory
kubectl --context astro-wsl -n astro-servers get pvc saved-factory-0
```

검증 환경에서는 중지에 8초, 시작에 2분 20초가 걸렸습니다. 중지할 때 월드가 한 번 더 저장됐고, 새 Pod가 같은 PVC에서 그 파일을 불러왔습니다. PVC를 지우면 월드도 사라지므로 재시작할 때 삭제하지 마세요.

### WSL을 계속 켜 두기

WSL은 열린 세션이 없으면 배포판을 끕니다. 그러면 systemd로 등록한 K3s와 게임 서버도 함께 꺼집니다. 검증 중에도 세션이 모두 끝나자 2분 안에 배포판이 `Stopped`로 바뀌었습니다. PowerShell에서 숨은 세션을 하나 열어 두면 계속 켜져 있습니다.

```powershell
Start-Process wsl.exe -ArgumentList '-d <배포판> --exec /bin/sleep infinity' -WindowStyle Hidden
```

Windows에 로그인할 때마다 자동으로 켜려면 같은 명령을 작업 스케줄러에 등록합니다.

```powershell
$d = '<배포판>'
$a = New-ScheduledTaskAction -Execute conhost.exe -Argument "--headless wsl.exe -d $d --exec /bin/sleep infinity"
$t = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$s = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit 0
Register-ScheduledTask -TaskName "Astroneer WSL $d" -Action $a -Trigger $t -Settings $s
```

`wsl.exe --shutdown`으로 재시작하기 전에는 접속자가 없는지 확인하고 월드를 백업하세요. 예약 작업은 로그인할 때만 시작되므로 재시작한 뒤에는 직접 시작합니다.

```powershell
Start-ScheduledTask -TaskName "Astroneer WSL $d"
```

검증 환경에서는 부팅 후 1분 안에 모든 Pod가 `Running`이 됐습니다. 게임은 서버 파일을 다시 받으므로 부팅부터 `ready`까지 3~6분이 걸렸습니다.

## 문제 해결

### WSL 재시작 후 게임 Pod가 `Error`일 때

`stage-stop` 로그에 `cp: cannot create regular file '/hook/deno': Permission denied`가 나오면 astroctl 0.2.0 이하의 배포 파일을 5단계의 두 번째 명령 없이 적용한 클러스터입니다. 아래와 같이 고칩니다. 월드 PVC는 유지됩니다. `second`도 같은 방법으로 고칩니다.

> 정상 실행 중인 서버에 적용하면 Pod가 바로 교체됩니다. 접속자가 없을 때 저장하고 중지한 뒤 적용하세요.

```sh
kubectl --context astro-wsl -n astro-servers logs factory-0 -c stage-stop
kubectl --context astro-wsl -n astro-servers patch statefulset factory --type=json -p '[
  {"op":"test","path":"/spec/template/spec/initContainers/1/name","value":"stage-stop"},
  {"op":"replace","path":"/spec/template/spec/initContainers/1/command/2",
   "value":"cp -f \"$(command -v deno)\" /hook/deno && chmod 0555 /hook/deno"}]'
kubectl --context astro-wsl -n astro-servers delete pod factory-0
```

### 외부 UDP 응답이 0일 때

에코 서버 로그부터 봅니다.

```sh
kubectl --context astro-wsl -n astro-servers logs udp-echo --tail=5
kubectl --context astro-wsl -n astro-router logs deploy/playit-agent --tail=20
```

| 관찰 | 원인과 조치 |
| --- | --- |
| 에코 로그에 패킷이 있음 | 돌아오는 경로 문제입니다. PC의 방화벽과 VPN을 확인합니다. |
| 에코 로그가 비어 있고 에이전트가 `playit connected` | Playit 방화벽이 PC의 공인 IP를 막고 있는지 먼저 확인합니다. 검증 중에도 이 증상이 나왔고, 허용 목록에 PC의 공인 IP를 추가하자 응답이 0/15에서 15/15로 바뀌었습니다. |
| 에이전트에 `tunnel_count=0` | 키와 다른 에이전트에 터널을 만들었습니다. |
| 에이전트가 `ContainerCreating`에서 멈춤 | `playit-agent` Secret이 없습니다. 7단계를 확인합니다. |

에이전트 로그의 IPv6 `Network unreachable`과 시작 직후 `SessionNotSetup` 경고는 `playit connected`가 함께 나오면 무시해도 됩니다.

직접 만든 테스트 Pod로 내부 구간을 확인할 때는 Pod가 뜬 뒤 몇 초 기다렸다가 보내세요. 네트워크 정책이 새 Pod에 적용되기 전에 보낸 패킷은 버려질 수 있습니다.
