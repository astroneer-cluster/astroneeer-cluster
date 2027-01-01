# 노드와 저장소

[English](../en/cluster.md) · 한국어 · [日本語](../ja/cluster.md)

서버를 여러 컴퓨터에서 실행하거나 월드를 첫 번째 컴퓨터가 아닌 곳에 보관할 때 읽는 문서입니다. 컴퓨터 한 대에서도 게임 파일을 공유할 수 있습니다. [코딩 어시스턴트](assistant.md)에게 맡길 수도 있습니다. 작업마다 필요한 정보를 먼저 적었습니다.

[할 수 있는 것](#할-수-있는-것) · [저장소 고르기](#저장소-고르기) · [게임 파일 공유하기](#게임-파일-공유하기) · [노드 추가](#노드-추가) · [Longhorn 설치](#longhorn-설치) · [OpenEBS 설치](#openebs-설치) · [새 서버를 다른 노드나 저장소에 만들기](#새-서버를-다른-노드나-저장소에-만들기) · [월드 옮기기](#월드-옮기기) · [노드 제거](#노드-제거) · [저장소 제거](#저장소-제거)

> `STORAGE_CLASS`, `SERVER_1_NODE`, `--with-settings`는 astroctl 0.11.0 이상이 필요합니다.

명령에는 직접 설치한 Ubuntu의 컨텍스트를 씁니다.

```sh
export KUBECONFIG=~/.kube/config ctx=astroneer
```

코딩 어시스턴트처럼 명령마다 새 셸이 열린다면 두 값을 매번 다시 설정합니다.

## 할 수 있는 것

- **노드**는 K3s 클러스터에 속한 컴퓨터입니다. 첫 번째 노드는 설치 스크립트를 실행한 컴퓨터이며 클러스터를 제어합니다. 이 컴퓨터가 꺼지면 서버를 관리하거나 접속할 수 없습니다.
- 노드를 추가하면 더 많은 게임을 실행할 수 있습니다. 장애에 대비하는 기능은 아닙니다. 노드가 고장 나도 그 서버가 다른 노드에서 다시 시작되지 **않습니다.**
- 여러 노드를 구성하려면 노드마다 x86_64에 직접 설치한 Ubuntu 24.04가 필요하고, 모든 노드가 같은 사설 네트워크에 있어야 합니다. WSL에서는 [같은 PC의 두 번째 배포판](install.md#wsl)만 노드로 쓸 수 있으며 설치 스크립트가 추가합니다.
- K3s v1.35.5, Longhorn 1.13.1, OpenEBS 4.6.2를 2026-12-26에 Ubuntu 24.04 가상 머신 2대로 시험했습니다. 노드를 추가하고 제거했으며, 저장소마다 월드를 만들고 백업, 복원, 이동을 확인했습니다. 두 번째 노드에서의 실제 플레이, 노드 3대 이상, 노드 고장, 실제 PC는 확인하지 않았습니다.

astroctl 0.18.0 설치 스크립트는 ARM64에서 WSL을 사용하지 않는 Ubuntu 24.04 노드 1대만 허용합니다. [ARM64 시험](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/verification/arm64-orbstack.md)에서는 Ubuntu 24.04 노드 1대에 정적 월드마다 별도의 `local-path` 볼륨을 사용했습니다. ARM64 WSL, ARM64 다중 노드, x86_64와 ARM64를 혼합한 클러스터, [API로 만든 월드](https://github.com/astroneer-cluster/astroneeer-cluster/issues/49)는 시험 대상에서 제외했습니다. 아래 노드와 저장소 절차는 x86_64에서 사용하세요.

## 저장소 고르기

astroctl 0.13.0으로 설치하면 각 서버는 전용 영구 볼륨 클레임(PVC)의 `Astro/Saved`에 월드와 설정을 보관합니다. Longhorn을 선택하면 이 데이터가 여러 노드에 복제됩니다. 월드 저장소만 바꾸면 Steam에서 받은 게임 파일은 캐시되지 않습니다.

기본 설정에서는 게임 파일이 게임 컨테이너에 있습니다. 같은 Pod 안에서도 K3s가 게임 컨테이너를 재시작하면 파일을 다시 내려받습니다. `astroctl stop`으로 서버를 중지하면 Pod가 삭제됩니다. 다음에 시작할 때는 같은 노드에서도 새 Pod가 게임 파일을 내려받고 기존 월드를 엽니다.

| 저장소 | `STORAGE_CLASS` | 월드가 있는 곳 | 이럴 때 고르세요 |
| --- | --- | --- | --- |
| 로컬 폴더 | `local-path` | 노드 한 대의 `~/.astroneer/storage`. 게임도 그 노드에서만 실행됩니다. | 컴퓨터가 한 대이거나 단순한 구성을 원할 때. 기본값입니다. |
| Longhorn | `longhorn` | 여러 노드에 복사본을 둡니다. 게임은 어느 노드에서나 실행할 수 있습니다. | 노드가 2대 이상이고 서버를 노드 사이에서 옮기고 싶을 때. 메모리, CPU, 네트워크를 더 씁니다. 컴퓨터가 한 대면 나은 점이 없고, 시험하지도 않았습니다. |
| OpenEBS Local PV Hostpath | `openebs-hostpath` | 노드 한 대의 `/var/openebs/local`. 게임도 그 노드에서만 실행됩니다. | 이미 OpenEBS를 쓰고 있을 때. 게임에는 로컬 폴더보다 나은 점이 없습니다. |
| 다른 저장소 | `kubectl get storageclass`에 나오는 이름 | 저장소에 따라 다름 | 이미 쓰고 있을 때. 파일 시스템이 있는 `ReadWriteOnce` 볼륨을 지원해야 합니다. 확인하지 않았습니다. |

- 새로 만드는 월드에만 적용됩니다. 이미 있는 월드는 [월드 옮기기](#월드-옮기기)를 따르세요.
- 복사본은 백업이 아닙니다. 월드를 지우거나 월드가 손상되면 모든 복사본이 똑같이 됩니다. [백업](operate.md#월드-백업과-복원)은 계속 만드세요.

## 게임 파일 공유하기

astroctl 0.13.0부터 기존 정적 서버를 한 대씩 전환할 수 있습니다. 설치 작업(Job) 하나가 Steam에서 받은 빌드를 별도 PVC에 저장합니다. 각 노드는 빌드마다 한 번만 SSD에 복사하고 게임은 그곳에서 파일을 읽습니다. 각 서버는 기존 월드 PVC를 계속 씁니다. CLI 업데이트나 `astroctl init`만으로는 서버가 전환되지 않습니다.

게임 파일 공유 도구는 [게임 이미지 v0.1.0](https://github.com/astroneer-cluster/astro-game-server/releases/tag/v0.1.0)의 다이제스트 `sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e`을 쓰는 기존 서버에서만 사용할 수 있습니다. 설치 작업(Job)과 게임의 이미지가 일치해야 합니다. `astroctl updates`에 v0.1.1이 표시돼도 기존 이미지를 유지하세요. v0.1.1을 쓰는 새 서버에는 이 절차를 적용할 수 없습니다.

공유 스크립트와 복구 명령은 운영자가 직접 실행합니다. 코딩 어시스턴트는 현재 구성을 읽기 전용으로 확인하고 절차를 안내합니다.

**1. 설치 상태를 확인합니다.** 첫 번째 노드에서 [CLI를 업데이트](astroctl.md#cli만-설치하기)하세요. Bash, `jq`, `sha256sum`, `kubectl`과 게임 이미지 v0.1.0이 필요합니다. 위에서 설정한 컨텍스트(WSL은 `astro-wsl`)를 사용합니다. CLI와 Kubernetes가 같은 설치 환경을 가리키는지 확인하고 `factory`를 서버 ID로 바꾸세요. API로 만든 서버는 지원하지 않습니다.

```sh
astroctl --version
astroctl list
kubectl --context "$ctx" -n astro-servers get statefulsets,pvc
cd "$(npm root -g)/@mirolab/astroctl/bundle"
claim=deploy/k3s/overlays/shared-builds/claim.yaml
```

게임이 실행될 수 있는 모든 노드의 SSD에 빈 전용 폴더 `/var/lib/astroneer/build-cache`를 준비합니다(소유자 `1000:1000`, 권한 `0755`). 이 `hostPath` 사용을 허용하고 보관할 빌드와 임시 복사본을 둘 공간을 확보하세요. 신뢰하는 준비 작업만 여기에 쓸 수 있어야 합니다.

**2. 빌드용 PVC를 한 번 만듭니다.** 아래 두 방법 중 하나를 고르세요. 먼저 요청 용량 20GiB와 스토리지 클래스를 확인합니다. `astro-game-builds`가 이미 있으면 용도와 설정을 확인한 뒤 재사용하세요.

**여러 노드**에서는 [Longhorn](#longhorn-설치)의 `ReadWriteMany`와 각 노드의 NFS 클라이언트(Ubuntu는 `nfs-common`)가 필요합니다.

```sh
kubectl --context "$ctx" create -f "$claim"
```

**노드가 한 대뿐일 때**는 `local-path`와 `ReadWriteOnce`를 쓸 수 있습니다. 설치 Job과 빌드를 공유하는 모든 게임이 그 노드에서 실행돼야 합니다. 이 구성은 실제 클러스터에서 아직 시험하지 않았습니다.

```sh
kubectl patch --local -f "$claim" --type=merge \
  -p '{"spec":{"storageClassName":"local-path","accessModes":["ReadWriteOnce"]}}' -o yaml |
  kubectl --context "$ctx" create -f -
```

**3. 빌드 하나를 설치합니다.** 게임 버전과 Windows 디포 `728471`의 Steam 매니페스트 ID가 맞는지 확인하세요. 아래 값은 예시입니다. 먼저 미리 보기를 확인한 뒤 `--apply`를 붙여 실행합니다.

```sh
version=1.47.12.0
manifest=7449191566742934384
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest"
bash scripts/k3s/shared-builds.sh --context "$ctx" install "$version" "$manifest" --apply
kubectl --context "$ctx" -n astro-servers wait --for=condition=complete --timeout=1h "job/install-build-$manifest"
```

완료된 Job과 ConfigMap을 보관하세요. 빌드를 선택할 때 스크립트가 둘 다 확인합니다. Job이 실패하면 서버는 기존 빌드로 두고 Job 로그를 확인하세요.

**4. 서버 한 대를 전환합니다.** 다른 관리 요청을 잠시 중단하고 아래 명령을 하나씩 실행하세요. 접속자가 없는지 확인하고 월드를 저장한 뒤 서버를 중지하고 [월드를 백업](operate.md#월드-백업과-복원)하세요. 첫 전환을 되돌릴 수 있도록 기존 Pod 템플릿(`$template`)을 비공개로 보관합니다. 이미 중지한 서버는 백업부터 진행합니다.

```sh
astroctl players factory
astroctl save factory --wait
astroctl stop factory --wait
astroctl backup factory --context "$ctx" --no-save
template=$(mktemp "$HOME/factory-before-switch.XXXXXXXX")
kubectl --context "$ctx" -n astro-servers get statefulset factory -o json |
  jq -e '{uid:.metadata.uid, template:.spec.template}' > "$template"
echo "$template"
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory
```

백업과 미리 보기가 성공해야 진행합니다. 서버 ID와 마운트 경로를 확인하세요. 기존 Pod가 남아 있거나 다른 Pod가 월드 PVC를 쓰고 있다면 해당 Pod가 종료될 때까지 기다립니다.

```sh
bash scripts/k3s/shared-builds.sh --context "$ctx" select "$version" "$manifest" factory --apply
astroctl start factory --wait --timeout 1500
kubectl --context "$ctx" -n astro-servers logs factory-0 -c prepare-build
astroctl status factory
```

선택한 버전과 열린 월드를 확인한 뒤 다음 서버에서 4단계를 반복하세요. 로컬에 검증된 복사본이 있어도 새 Pod는 원본 PVC를 마운트해야 합니다.

**되돌리기.** 서버를 중지하고 다른 관리 요청을 잠시 중단합니다. 이전 공유 빌드로 돌아가려면 그 버전과 매니페스트로 다시 선택하세요. 첫 전환을 취소하려면 `template`에 해당 서버의 공유 전 백업 파일 경로를 지정합니다. 이후에 바꾼 설정 중 유지할 것이 있는지 확인하세요. 서버 Pod와 월드 PVC를 쓰는 다른 Pod가 모두 종료된 뒤 Bash에서 다음 명령을 실행합니다.

```sh
(
  set -euo pipefail
  k=(kubectl --context "$ctx" -n astro-servers)
  patch=$("${k[@]}" get statefulset factory -o json |
    jq -ec --slurpfile old "$template" '
      select(.metadata.uid == $old[0].uid and .metadata.deletionTimestamp == null
        and .spec.replicas == 0 and (.status.replicas // 0) == 0
        and any(.spec.template.spec.initContainers[]; .name == "prepare-build")
        and all($old[0].template.spec.initContainers[]; .name != "prepare-build")) |
      [{op:"test",path:"/metadata/resourceVersion",value:.metadata.resourceVersion},
       {op:"test",path:"/spec/replicas",value:0},
       {op:"replace",path:"/spec/template",value:$old[0].template}]')
  "${k[@]}" get pods -o json | jq -e '
    .items | all(.metadata.name != "factory-0" and
      all(.spec.volumes[]?; .persistentVolumeClaim.claimName != "saved-factory-0"))' >/dev/null
  "${k[@]}" patch statefulset factory --type=json --patch-file /dev/stdin <<< "$patch"
)
```

검사에 실패하면 진행을 멈추고 서버, 템플릿, PVC 사용 여부를 확인하세요. 필요하면 호환되는 월드 백업을 복원한 뒤 서버를 시작합니다. 사용 중인 빌드는 보관하세요.

업데이트나 서버 추가를 위해 설치 스크립트를 다시 실행하기 전에 게임 파일을 공유하는 중지된 서버마다 원래 Pod 템플릿을 복원하세요. 두 설정이 섞일 수 있습니다. 설치 스크립트를 `--no-start`로 실행하고 새 템플릿을 보관한 뒤 빌드를 다시 선택하고 시작하세요.

[두 노드 시험](https://github.com/astroneer-cluster/astroneeer-cluster/issues/144)에서 Steam 다운로드 1회, Pod 교체 후 재다운로드 0회, 서버별 저장과 같은 게임 버전 안에서의 복구를 확인했습니다. Steam 클라이언트 접속과 서로 다른 게임 버전 간 복구는 아직 확인하지 않았습니다.

## 노드 추가

| 정보 | 사용자에게 할 질문 | 확인 방법 |
| --- | --- | --- |
| 새 컴퓨터의 주소 | 사설 IP 주소와 그 컴퓨터의 사용자 이름은 무엇인가요? | 그 컴퓨터에서 `ip -4 -br addr` |
| 접속 | 첫 번째 노드에서 SSH 키로 로그인할 수 있나요? 없으면 1단계를 진행합니다. | `ssh -o BatchMode=yes <사용자>@<주소> true`가 질문 없이 끝나야 합니다. |
| 첫 번째 노드의 주소 | 묻지 않습니다. | `kubectl get nodes -o wide`의 `INTERNAL-IP` |
| 이름 | 묻지 않습니다. 다른 노드와 달라야 합니다. | 새 컴퓨터에서 `hostname`. `sudo hostnamectl set-hostname <이름>`으로 바꿉니다. |
| 시스템 | 묻지 않습니다. | `. /etc/os-release; echo $VERSION_ID; uname -m; grep -i microsoft /proc/sys/kernel/osrelease` |
| 다른 용도 | 그 컴퓨터에서 K3s, Docker, 다른 Kubernetes를 쓰고 있나요? | `ss -lnt`에 10250번 포트가 없어야 합니다. |
| 권한 | 그 컴퓨터의 `sudo`가 암호를 묻나요? 코딩 어시스턴트에게 맡긴다면 1단계처럼 그 컴퓨터에 저장합니다. 채팅에는 적지 않습니다. | `sudo -n true`가 성공하면 암호가 필요 없습니다. |

**1. 접속을 준비합니다.** 암호를 입력해야 하므로 이 단계는 사용자가 직접 합니다. 첫 번째 노드의 터미널에서 실행하세요. 이미 만든 키가 있으면 그대로 씁니다.

```sh
[ -e ~/.ssh/id_ed25519 ] || ssh-keygen -t ed25519
ssh-copy-id <사용자>@<새 컴퓨터의 주소>
```

코딩 어시스턴트에게 맡기려면 키의 암호(passphrase)를 비워 두세요. 암호가 있는 키는 `ssh-agent`를 쓸 때만 동작합니다.

나머지 단계를 코딩 어시스턴트에게 맡기고 새 컴퓨터의 `sudo`가 암호를 묻는다면 암호를 그 컴퓨터에 저장합니다. `ssh`로 로그인해 `mkdir -p -m 700 ~/.astroneer`를 실행한 뒤 [코딩 어시스턴트로 관리](operate.md#코딩-어시스턴트로-관리)에 있는 명령을 실행하세요.

**2. 노드 사이의 방화벽을 엽니다.** 두 컴퓨터에서 모두 `sudo ufw status`가 `inactive`이면 건너뜁니다. 아니면 컴퓨터마다 상대 컴퓨터의 주소를 넣어 실행합니다. 공유기에서 TCP 6443, TCP 10250, UDP 8472 포트를 외부로 열지 마세요.

```sh
sudo ufw allow from <상대 컴퓨터의 주소>
sudo ufw allow from 10.42.0.0/16
sudo ufw allow from 10.43.0.0/16
```

**3. 토큰을 전달합니다.** 첫 번째 노드에서 실행합니다. 토큰은 화면에 나오지 않고 새 컴퓨터로 바로 전달됩니다. 토큰이 있으면 누구나 클러스터에 들어올 수 있으니 다른 곳에 복사하지 마세요.

```sh
sudo cat /var/lib/rancher/k3s/server/node-token | ssh <사용자>@<새 컴퓨터의 주소> 'umask 077; cat > ~/join-token'
echo ~/.astroneer          # 다음 단계에서 씁니다
k3s --version              # 다음 단계에서 씁니다
```

**4. 새 컴퓨터를 연결합니다.** 새 컴퓨터에서 실행합니다. 첫 명령은 월드를 둘 폴더를 만듭니다. K3s는 모든 노드에서 같은 경로를 쓰므로, 이 컴퓨터의 사용자 이름이 달라도 3단계에 나온 폴더를 그대로 씁니다. 버전도 3단계에 나온 것을 씁니다. 모든 노드의 버전이 같아야 합니다.

```sh
sudo install -d -m 700 -o "$(id -un)" <3단계의 폴더>
sudo install -D -m 600 ~/join-token /etc/rancher/k3s/join-token && rm ~/join-token
curl -fsSL https://get.k3s.io -o k3s-install.sh
sudo env INSTALL_K3S_VERSION=v1.35.5+k3s1 K3S_URL=https://<첫 번째 노드의 주소>:6443 \
  K3S_TOKEN_FILE=/etc/rancher/k3s/join-token sh k3s-install.sh agent
```

**5. 첫 번째 노드에서 확인합니다.** 1분쯤 지나면 새 노드가 `Ready`여야 합니다.

```sh
kubectl wait --for=condition=Ready node/<이름> --timeout=120s
kubectl get nodes -o wide
```

`Ready`가 아니면 새 컴퓨터에서 `sudo journalctl -u k3s-agent -n 50 --no-pager`를 봅니다. 컴퓨터 사이의 방화벽, 같은 이름을 쓰는 컴퓨터, 잘못된 주소가 흔한 원인입니다.

## Longhorn 설치

| 정보 | 사용자에게 할 질문 | 기본값 |
| --- | --- | --- |
| 복사본 수 | 월드를 컴퓨터 몇 대에 보관할까요? | 노드 수, 최대 3. 아래 파일에는 2로 적혀 있습니다. |
| 공간 | 묻지 않습니다. Longhorn은 복사본을 두는 노드마다 서버 한 대에 5 GiB를 잡고, 디스크의 30%를 비워 둡니다. | 모든 노드에서 `df -h /var/lib` |

**1. 모든 노드를 준비합니다.** 첫 번째 노드도 포함합니다. `/var/lib`의 파일 시스템은 ext4나 XFS여야 합니다.

```sh
sudo apt-get install -y open-iscsi
sudo systemctl enable --now iscsid
df -T /var/lib
```

**2. 첫 번째 노드에서 설치합니다.** K3s에는 이런 프로그램을 설치하는 기능이 들어 있습니다. 아래 내용을 첫 번째 노드의 아무 폴더에나 `longhorn.yaml`로 저장하고, 두 숫자를 복사본 수로 바꿉니다.

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: longhorn
  namespace: kube-system
spec:
  repo: https://charts.longhorn.io
  chart: longhorn
  version: 1.13.1
  targetNamespace: longhorn-system
  createNamespace: true
  valuesContent: |-
    persistence:
      defaultClass: false
      defaultClassReplicaCount: 2
    defaultSettings:
      defaultReplicaCount: 2
```

```sh
kubectl apply -f longhorn.yaml
```

**3. 확인합니다.** 10분쯤 걸릴 수 있습니다. 모든 Pod가 `Running`, 모든 노드의 `READY`와 `SCHEDULABLE`이 `True`이고 `longhorn` 클래스가 있어야 합니다.

```sh
kubectl get pods -n longhorn-system
kubectl get nodes.longhorn.io -n longhorn-system
kubectl get storageclass longhorn
```

## OpenEBS 설치

Local PV Hostpath만 설치합니다. 정말 필요한지만 사용자에게 확인하면 됩니다. [저장소 고르기](#저장소-고르기)를 보세요.

첫 번째 노드에 아래 내용을 `openebs.yaml`로 저장합니다.

```yaml
apiVersion: helm.cattle.io/v1
kind: HelmChart
metadata:
  name: openebs
  namespace: kube-system
spec:
  repo: https://openebs.github.io/openebs
  chart: openebs
  version: 4.6.2
  targetNamespace: openebs
  createNamespace: true
  valuesContent: |-
    engines:
      local:
        lvm:
          enabled: false
        zfs:
          enabled: false
      replicated:
        mayastor:
          enabled: false
    loki:
      enabled: false
    alloy:
      enabled: false
```

```sh
kubectl apply -f openebs.yaml
kubectl get pods -n openebs                  # 몇 분 뒤 Running
kubectl get storageclass openebs-hostpath
```

## 새 서버를 다른 노드나 저장소에 만들기

`~/.astroneer/.env`에 [새 서버의 다른 설정](assistant.md#서버-추가)과 함께 아래 줄을 추가하고, 그 설명대로 설치 스크립트를 다시 실행합니다.

```ini
SERVER_2_NODE=astro-2
STORAGE_CLASS=longhorn
```

- `SERVER_2_NODE`에는 `kubectl get nodes`에 나오는 이름을 적습니다. 월드가 노드 한 대에 묶이는 저장소에서 의미가 있습니다. Longhorn에서는 게임을 실행할 노드를 Kubernetes가 고릅니다. WSL에서는 이 설정을 쓸 수 없습니다.
- `STORAGE_CLASS`는 이 줄이 파일에 있는 동안 이번과 다음 실행에서 새로 만드는 모든 월드에 적용됩니다. 이미 있는 월드는 그대로 둡니다.
- 저장소나 노드가 없으면 설치 스크립트가 서버를 바꾸기 전에 멈추고, 쓸 수 있는 이름을 알려 줍니다.

```sh
kubectl get pv -o custom-columns='WORLD:.spec.claimRef.name,STORAGE:.spec.storageClassName,NODE:.spec.nodeAffinity.required.nodeSelectorTerms[0].matchExpressions[0].values[0]'
```

월드마다 저장소와 노드를 보여 주는 명령입니다. `<none>`은 월드가 노드에 묶여 있지 않다는 뜻입니다. 서버의 설정 파일은 월드와 같은 곳에 있습니다. 첫 번째 노드의 `~/.astroneer/storage`가 아니라면 [게임 설정](settings.md)은 게임의 **Server Admin** 메뉴에서 바꾸세요.

## 월드 옮기기

백업을 거쳐 월드를 다른 저장소나 노드로 옮깁니다. `--with-settings`를 붙이면 설정, 암호, 관리자도 함께 옮깁니다. 옮기는 동안 서버는 꺼져 있습니다. 여러 서버를 옮길 때는 한 서버의 모든 단계를 끝낸 뒤 다음 서버를 시작하세요.

| 정보 | 사용자에게 할 질문 | 확인 방법 |
| --- | --- | --- |
| 서버 | 어느 서버를 옮길까요? | `astroctl list` |
| 옮길 곳 | 어느 저장소나 노드로 옮길까요? | `kubectl get storageclass`, `kubectl get nodes` |
| 서버 번호 | 묻지 않습니다. | `cat ~/.astroneer/setup/servers.env` |
| 설정 파일 | 빠진 값만 묻습니다. 키와 암호는 사용자가 채팅이 아니라 파일에 입력합니다. 원래 월드를 삭제한 뒤 3단계에서 설치 스크립트를 실행하므로 1단계 전에 확인합니다. | [실행할 때마다 필요한 설정](assistant.md#작업별로-필요한-정보) |
| 게임 이미지, CPU, 메모리 | 묻지 않습니다. 새 서버는 기본값으로 만들어지므로 2단계 전에 적어 둡니다. | `kubectl -n astro-servers get statefulset <ID> -o jsonpath='{.spec.template.spec.containers[?(@.name=="game")].image}{" "}{.spec.template.spec.containers[?(@.name=="game")].resources}{"\n"}'` |
| 시간 | 서버를 최대 30분 동안 꺼도 되나요? | `astroctl players <ID>` |
| 승인 | 백업한 뒤 원래 월드를 삭제합니다. 괜찮나요? | 필수 |

예시는 번호가 1인 `factory` 서버를 옮깁니다.

**1. 중지하고 백업합니다.** 서버가 이미 중지되어 있으면 첫 명령은 건너뜁니다. 마지막 명령은 백업의 내용만 보여 줍니다.

```sh
astroctl stop factory --wait
astroctl backup factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz &&
  astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings
```

백업이 성공하고 목록의 저장 파일과 날짜가 맞을 때만 계속하세요. 파일이 이미 있다고 나오면 예전에 옮길 때 만든 백업이라 옛 월드가 들어 있습니다. 그때는 이 순서의 모든 명령에 새 파일 이름을 쓰세요.

**2. 원래 월드를 삭제합니다.** 백업이 없으면 되돌릴 수 없습니다.

```sh
kubectl -n astro-servers delete statefulset factory
kubectl -n astro-servers delete pvc saved-factory-0
```

**3. 새 위치에 만듭니다.** `~/.astroneer/.env`에 `STORAGE_CLASS`를 적습니다. 노드를 바꾸려면 `SERVER_1_NODE`를 적습니다. 그다음 설치된 버전의 설치 스크립트를 게임을 켜지 않고 실행합니다. `factory`의 빈 월드를 만들고 다른 서버는 그대로 둡니다. [게임 이미지](operate.md#게임-이미지-교체)나 [CPU와 메모리 요청량](operate.md#게임의-자원-요청량)을 바꿔 쓰고 있었다면 4단계 전에 다시 설정하세요.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
ASTROCTL_LANG=ko bash ubuntu-setup.sh --yes --no-start
```

**4. 월드를 되돌리고 서버를 시작합니다.** 3단계에서 정한 이름과 암호도 백업의 것으로 바뀝니다.

```sh
astroctl restore factory --context $ctx --file ~/.astroneer/backup/factory-move.tar.gz --with-settings --apply
astroctl start factory --wait --timeout 1500
astroctl saves factory
```

2~4단계에서 실패해도 백업에 모두 남아 있습니다. 원인을 고치고 3단계부터 계속하세요. 서버에 접속해 월드를 확인할 때까지 백업을 지우지 마세요. 새 위치는 [월드마다 저장소를 보여 주는 명령](#새-서버를-다른-노드나-저장소에-만들기)으로 확인합니다.

## 노드 제거

직접 추가한 컴퓨터에만 해당합니다. WSL의 노드 2는 [삭제 스크립트](install.md#삭제)가 노드 1과 함께 삭제합니다.

| 정보 | 사용자에게 할 질문 | 확인 방법 |
| --- | --- | --- |
| 노드 | 어느 컴퓨터를 뺄까요? 첫 번째 노드는 뺄 수 없습니다. | `kubectl get nodes` |
| 그 노드의 월드 | 월드를 각각 어디로 옮길까요? 아니면 삭제해도 되나요? | [월드마다 저장소를 보여 주는 명령](#새-서버를-다른-노드나-저장소에-만들기) |
| 시간 | 그 노드의 서버를 꺼도 되나요? `playit-agent`나 `astro-router-relay`가 그 노드에 있으면 모든 서버의 접속이 잠시 끊깁니다. Playit을 쓰지 않으면 릴레이는 항상 첫 번째 노드에서 실행됩니다. | `kubectl get pods -A -o wide --field-selector spec.nodeName=<이름>` |

월드를 옮기지 않고 삭제하려면 [서버 한 대 삭제](astroctl.md#서버-한-대-삭제)를 따르세요. 먼저 해당 저장소가 지원되는지 확인하세요.

**1. 월드를 옮깁니다.** 그 노드에 묶인 월드를 [월드 옮기기](#월드-옮기기)로 옮깁니다. 그 노드에서 실행 중인 다른 서버는 `astroctl stop <ID> --wait`로 중지합니다.

**2. Longhorn을 쓸 때만: 복사본을 옮깁니다.** 노드가 2대면 먼저 모든 볼륨의 복사본을 1개로 줄입니다. 마지막 명령에 그 노드의 복사본이 나오지 않을 때까지 기다립니다.

```sh
for volume in $(kubectl -n longhorn-system get volumes.longhorn.io -o name); do
  kubectl -n longhorn-system patch "$volume" --type=merge -p '{"spec":{"numberOfReplicas":1}}'
done
kubectl -n longhorn-system patch nodes.longhorn.io <이름> --type=merge \
  -p '{"spec":{"allowScheduling":false,"evictionRequested":true}}'
kubectl -n longhorn-system get replicas.longhorn.io -o wide
```

**3. 클러스터에서 노드를 뺍니다.**

```sh
kubectl drain <이름> --ignore-daemonsets --delete-emptydir-data --timeout=300s
kubectl delete node <이름>
```

**4. 그 컴퓨터에서 K3s를 삭제합니다.**

```sh
sudo /usr/local/bin/k3s-agent-uninstall.sh
```

**5. 서버를 다시 시작합니다.** 1단계에서 중지한 서버를 `astroctl start <ID> --wait --timeout 1500`으로 시작합니다.

그 컴퓨터에 `sudo` 암호를 저장했다면 그곳에서 `rm ~/.astroneer/.env`로 지우세요.

[노드 추가](#노드-추가)의 4단계에서 만든 폴더는 그 컴퓨터에 남습니다. Longhorn이나 OpenEBS를 썼다면 `/var/lib/longhorn`이나 `/var/openebs`도 남습니다. 필요한 월드가 없는지 확인한 뒤에만 지우세요. `ufw`를 쓴다면 추가한 규칙도 지웁니다.

## 저장소 제거

Longhorn이나 OpenEBS가 설치되어 있으면 삭제 스크립트가 실행되지 않으므로 먼저 제거합니다.

| 정보 | 사용자에게 할 질문 | 확인 방법 |
| --- | --- | --- |
| 저장소의 월드 | 로컬 폴더로 옮길까요, 아니면 백업한 뒤 삭제할까요? | [월드마다 저장소를 보여 주는 명령](#새-서버를-다른-노드나-저장소에-만들기) |
| 다른 용도 | 다른 프로그램도 이 저장소를 쓰나요? | `kubectl get pvc -A` |

월드를 옮기지 않고 삭제하려면 [서버 한 대 삭제](astroctl.md#서버-한-대-삭제)를 따르세요. 먼저 해당 저장소가 지원되는지 확인하세요.

**1.** [모든 월드를 옮깁니다](#월드-옮기기). `STORAGE_CLASS`는 `local-path`로 적습니다. `kubectl get pvc -A`에 제거할 스토리지 클래스가 더 이상 나오지 않아야 합니다.

**2.** Longhorn을 제거합니다. 두 번째 명령은 몇 분 걸릴 수 있습니다.

```sh
kubectl -n longhorn-system patch settings.longhorn.io deleting-confirmation-flag --type=merge -p '{"value":"true"}'
kubectl -n kube-system delete helmchart longhorn
kubectl delete namespace longhorn-system
```

OpenEBS는 다음과 같이 제거합니다.

```sh
kubectl -n kube-system delete helmchart openebs
kubectl delete namespace openebs
```

**3.** 남은 것이 없는지 확인합니다. 데이터 폴더 `/var/lib/longhorn`과 `/var/openebs`는 노드에 남을 수 있습니다.

```sh
kubectl get namespaces
kubectl get storageclass
```

[모두 삭제](install.md#삭제)하기 전에는 월드를 `astroctl backup`으로 백업하거나 `local-path`로 옮기세요. 삭제 스크립트는 로컬 폴더의 월드만 백업하며, 월드가 다른 곳에 있으면 멈춥니다.
