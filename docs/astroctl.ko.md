# astroctl로 K3s와 Astroneer 운영하기

게임 서버를 관리할 때는 [API 인증](#api-인증)부터 시작합니다. K3s를 막 설치한 관리자는 아래 순서로 클러스터를 확인한 뒤 배포할 구성을 고릅니다. 게임 관리에는 Kubernetes 관리자 자격 증명이 필요하지 않습니다.

Ubuntu나 WSL 2에 처음부터 설치한다면 [Ubuntu 설치 매뉴얼](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md)의 스크립트를 사용하세요. K3s, astroctl, Playit, 게임 서버를 한 번에 설치합니다.

## 0.1.0에서 업데이트

신규 설치 전에 `npm install -g @mirolab/astroctl@0.10.0`을 실행하세요. 0.1.0은 최신 저장소에서 삭제된 설치 스크립트를 찾습니다. 이미 준비한 설치 경로는 유지됩니다. 새 배포 템플릿은 별도 `--home` 경로에서 검토하세요. 기존 등록의 템플릿이나 PVC를 자동으로 바꾸지 않습니다.

| 작업 | 명령 |
| --- | --- |
| 로컬 배포 파일 준비 | `astroctl cluster install` |
| Playit 파일 준비 | `astroctl cluster install --ingress playit --public-ip IP --public-port PORT --origin-ip PRIVATE_IP` |
| 터널 키 등록 | `astroctl playit setup --context NAME --apply` |
| 정적 서버 상태 준비 | `astroctl cluster bootstrap --context NAME` |
| 예약 점검 | `astroctl cluster reservations --context NAME --registry PATH --inventory PATH` |
| 인증서 발급 옵션 확인 | `astroctl certificate issue --help` |
| 격리 환경 검증 목록 | `astroctl lab --help` |

부트스트랩과 예약 명령은 기본적으로 계획을 표시합니다. 검토 후에만 `--apply`를 추가하세요. 인증서 발급에는 OpenSSL 3 이상과 전용 계정이 필요합니다. 일부 lab 명령은 리소스를 만들거나 중단시키므로 격리된 테스트 환경에서만 사용하세요.

## 설치와 접속 대상 확인

도움말과 실행 결과의 기본 언어는 영어입니다. 한국어로 보려면 `export ASTROCTL_LANG=ko`를 `~/.bashrc`에 추가하세요.

Node.js 22.14 이상을 사용합니다. 0.2.0부터 배포 템플릿은 npm 패키지에 포함되며 [통합 저장소의 GitHub Actions](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/.github/workflows/release.yml)에서만 게시합니다.

```sh
npm install -g @mirolab/astroctl
astroctl --help
astroctl init
astroctl cluster explain
```

`init`은 로컬 설정을 준비합니다. 설치 경로는 `--home`, `ASTRONEER_HOME`, `~/.astroneer` 순으로 선택합니다. `cluster explain`은 클러스터 연결 없이 예상 구조를 설명합니다.

실제 점검에는 `kubectl`과 신뢰할 수 있는 kubeconfig가 필요합니다. 아래 예시는 POSIX 셸 기준입니다. `my-k3s`를 목록에서 확인한 컨텍스트 이름으로 바꾸세요.

```sh
kubectl config get-contexts
CTX=my-k3s
kubectl --context "$CTX" get nodes
astroctl cluster namespaces --context "$CTX"
astroctl cluster ports --context "$CTX"
astroctl cluster status --context "$CTX" --json
```

노드가 `Ready`인지 먼저 확인합니다. 새 클러스터라면 아직 `astro-router`와 `astro-servers`가 없어도 됩니다. 조회 권한 부족이나 연결 오류로 생긴 빈 결과는 설치 여부를 판단하는 근거로 쓰지 않습니다. [K3s 기본 kubeconfig](https://docs.k3s.io/cluster-access)는 클러스터 전체에 대한 관리자 권한을 주므로 게임 운영자에게 배포하지 마세요. 인벤토리에는 별도의 읽기 전용 계정을 쓰고, 배포 작업에서만 승인된 쓰기 권한을 사용합니다.

전체 현황을 보려면 클러스터 범위에서 `namespaces`, `nodes`, `storageclasses`를, 각 네임스페이스에서는 `services`, `ingresses`, `pods`, `deployments`, `statefulsets`, `daemonsets`, `networkpolicies`, `persistentvolumeclaims`를 목록으로 읽는 권한이 필요합니다. 이때 Secret 읽기 권한은 필요하지 않습니다. 한 네임스페이스만 담당한다면 `astroctl cluster ports --context "$CTX" --namespace astro-servers`처럼 조회 범위를 좁힙니다.

## 네임스페이스 읽기

| 이름 | 용도와 확인할 항목 |
| --- | --- |
| `default` | 네임스페이스를 지정하지 않은 리소스의 기본 위치입니다. 여기 있는 `kubernetes` Service는 클러스터 API를 가리킵니다. |
| `kube-system` | CoreDNS, Traefik, 로컬 스토리지 프로비저너 등 설치한 시스템 구성 요소를 확인합니다. |
| `kube-public` | 클러스터 공용 정보를 위한 공간입니다. 민감한 설정을 두지 않습니다. |
| `kube-node-lease` | 노드별 Lease에 기록되는 생존 신호를 제어 영역이 확인합니다. |
| `astro-router` | 관리 API, 라우터 제어기와 UDP 릴레이를 둡니다. 선택한 프로필에 따라 Playit 에이전트와 승인 웹훅도 여기에 있습니다. |
| `astro-servers` | 서버마다 StatefulSet, 게임과 체커가 함께 실행되는 Pod, Service, 월드 PVC를 둡니다. 동적 등록을 사용하면 AstroneerServer도 여기에 생성됩니다. |

목록에 다른 네임스페이스가 보이면 설치한 구성 요소의 소유자와 용도를 확인합니다. 한 네임스페이스 안에서 어떤 워크로드가 어떤 Service와 PVC를 쓰는지 확인하려면 다음처럼 조회합니다. [Kubernetes 기본 네임스페이스](https://kubernetes.io/docs/concepts/overview/working-with-objects/namespaces/)

```sh
kubectl --context "$CTX" -n astro-servers get statefulsets,pods,services,pvc
kubectl --context "$CTX" -n astro-router get deployments,services,ingresses
kubectl --context "$CTX" -n astro-servers get networkpolicies
```

## 첫 배포 준비

관리자는 원하는 작업 폴더에서 내장 배포 파일을 준비합니다. 다른 사본을 검토한 경우에만 설치 명령에 명시적으로 --source PATH를 추가하세요. 설치 경로의 `cluster/`에 있는 사본에서 사이트에 맞게 이미지, 호스트명, 레지스트리와 라우팅 주소를 정합니다. 예시 주소와 `:local` 태그는 실제 배포 전에 교체하세요. 토큰, 개인 키, 백업은 소스 디렉터리 밖에 둡니다.

```sh
astroctl cluster install
astroctl cluster deploy --overlay single-node-management --context "$CTX"
```

위 명령은 로컬 준비와 미리보기까지 진행합니다. 다음 표에서 필요한 기능을 갖춘 오버레이 하나를 선택합니다.

| 목적 | 선택할 오버레이와 선행 조건 |
| --- | --- |
| 기본 저장소와 권한만 확인 | `single-node` 또는 `multi-node`. 관리 API가 없습니다. |
| HTTPS 인증과 게임 조회 | `single-node-management` 또는 `multi-node-management`. [이미지, 인증서, 토큰과 Ingress](../deploy/k3s/README.md#https-management)를 준비합니다. |
| 단일 노드에서 시작과 중지 | `single-node-lifecycle`. [초기 상태와 전용 제어 인증서](../deploy/k3s/README.md#single-controller-lifecycle)가 추가로 필요합니다. |
| 시작·중지와 비공개 UDP 릴레이 | `single-node-lifecycle-relay`. [릴레이와 외부 인입](../deploy/k3s/base/relay/README.md)을 별도로 검증합니다. |
| 사전 할당한 주소로 서버 생성 | [Direct 또는 Playit 프로비저닝](provisioning.md). 등록, 라우팅, 저장소 및 승인 검증을 끝낸 사이트에서만 활성화합니다. `multi-node-direct-provisioning`은 렌더링 전용입니다. |

새 환경에서 선택한 오버레이의 선행 조건과 미리보기 결과를 확인한 뒤에만 `cluster deploy`에 `--apply`를 추가합니다. 기존 사이트에 전체 오버레이를 다시 적용하면 게임의 복제본 수가 0으로 바뀔 수 있습니다. 업그레이드 시에는 [워크로드별 갱신 절차](../deploy/k3s/README.md#graceful-game-termination)를 따르고, 제어기의 상태와 이미 예약한 슬롯을 보존합니다.

동적 등록을 준비하는 경우 [초기 슬롯 예약과 인증서 발급 순서](provisioning.md#prepare-an-isolated-profile)를 확인하세요. 등록용 발급자는 전용 자격 증명으로 체커 서버 인증서를 발급합니다. [Playit 에이전트 키](../scripts/k3s/playit-secret.md)는 터널 전용이며 API 로그인에 쓸 수 없습니다.

## API 인증

API 주소에는 Ingress의 `https://호스트명`과 필요한 경우 포트 번호만 입력합니다. `/api`를 주소에 붙이지 않습니다. 예시 도메인과 파일 경로를 운영자가 제공한 값으로 교체하세요. 사설 CA를 쓰는 경우에만 신뢰할 CA 인증서를 `--ca`로 지정합니다. 토큰 파일은 본인만 읽을 수 있도록 보호합니다. POSIX에서는 본인이 소유한 일반 파일에 `chmod 600 /secure/viewer`를 적용하고 Windows에서는 파일 ACL을 확인하세요.

```sh
astroctl auth login --url https://astro.example.test \
  --token-file /secure/viewer --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
```

로그인은 HTTPS 인증서와 [`GET /api/me` 응답](SPEC.md#authenticated-caller-discovery)을 확인한 뒤 프로필을 저장합니다. 프로필에는 주소와 파일 경로만 남습니다. [기본 관리 설정](../deploy/k3s/base/management/config.json)의 `viewer`는 `factory`의 `view`만 받으므로 응답은 다음과 같습니다.

```json
{"actor":"viewer","cluster_permissions":[],"servers":{"factory":"view"}}
```

`list`에는 등록 전 미리 부여한 권한도 나타납니다. 실제 등록 여부와 준비 상태는 서버별로 확인합니다. `view`로 상태, 플레이어와 저장 목록을 조회할 수 있고 `operate`는 시작·중지와 게임 명령까지 허용합니다. `servers:create`는 서버 생성 전용입니다. 이 권한이 있어도 사이트의 동적 생성 기능이 꺼져 있으면 새 등록을 받지 않습니다.

로그아웃은 `astroctl auth logout`으로 로컬 프로필을 지웁니다. 토큰 자체를 폐기하려면 관리자가 `astro-router`의 `astro-api-tokens`와 호출자 설정을 갱신하고 모든 API Pod를 교체해야 합니다. 교체 후 이전 토큰의 거절과 새 토큰의 권한을 각각 확인합니다. 같은 경로에서 토큰을 교체하면 다음 명령이 새 파일을 읽습니다. 토큰 값은 명령줄, 로그 또는 이슈에 넣지 마세요.

## 게임 관리와 결과 확인

```sh
astroctl status factory
astroctl players factory
astroctl saves factory
```

게임이 중지돼 있으면 로그인은 성공해도 체커 조회가 `503`을 반환할 수 있습니다. 시작·중지가 필요한 경우 해당 서버에 `operate` 권한을 가진 파일로 로그인하고 수명 주기 제어가 활성화됐는지 확인합니다.

```sh
astroctl auth login --url https://astro.example.test \
  --token-file /secure/operator --ca /secure/ingress-ca.crt
astroctl start factory --wait
astroctl status factory
```

작업이 `202`로 접수되면 작업 ID와 대상 서버를 함께 보관합니다. 대기 시간이 지났을 때는 먼저 `astroctl operation factory "$OPERATION_ID"`로 진행 상황을 확인합니다. 같은 요청을 재시도할 때는 같은 멱등성 키를 사용합니다. 중지할 때는 사용자 접속과 저장 결과를 확인한 뒤 `astroctl stop factory --wait`를 실행합니다. [작업 조회 권한과 상태](SPEC.md#management-operation-references)

## 월드 백업과 복원

이 절과 다음 절의 명령은 astroctl 0.7.0부터 사용할 수 있습니다. `kubectl`과 월드에 접근할 수 있는 Kubernetes 컨텍스트가 필요하므로 클러스터 관리자가 실행합니다. 실행 중인 서버에는 `operate` 권한이 있는 API 로그인도 필요합니다. 중지된 서버에는 로그인이 필요하지 않습니다.

```sh
astroctl backup factory --context "$CTX"
astroctl restore factory --context "$CTX" --file ~/.astroneer/backup/<파일 이름>
astroctl restore factory --context "$CTX" --file ~/.astroneer/backup/<파일 이름> --apply
```

`backup`은 게임을 멈추지 않고 월드를 `~/.astroneer/backup`에 `tar.gz` 파일 하나로 저장합니다. `restore`는 `--apply`가 없으면 복원할 내용만 보여 줍니다. `--apply`를 추가하면 실행 중인 서버를 중지하고 현재 월드를 백업한 뒤, 저장된 게임을 교체하고 서버를 다시 시작합니다. 중지된 서버는 중지된 상태로 둡니다. 접속자가 있으면 실행하지 않습니다. 백업 파일에는 서버 비밀번호가 들어 있으니 접근 권한을 제한하고 클러스터 밖에도 보관하세요. [백업과 복원의 자세한 동작](../cli/docs/guide.ko.md#백업과-복원)

## 서버 관리자 등록

```sh
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context "$CTX"
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context "$CTX" --apply
```

Steam 프로필의 URL이나 17자리 번호로 게임의 관리자를 등록합니다. 서버를 다시 시작하므로 접속자가 없을 때 실행하세요. 등록한 사람이 접속한 뒤 게임 메뉴에 **Server Admin**이 보이는지 확인하세요. 해제하려면 `--remove --apply`를 추가합니다. 게임의 관리자가 되어도 API 토큰의 권한은 바뀌지 않습니다. [관리자 등록의 자세한 동작](../cli/docs/guide.ko.md#서버-관리자-등록)

## 코딩 에이전트로 관리

`astroctl init`은 설치 경로에 Claude Code, Codex, Antigravity(`agy`)용 `AGENTS.md`와 스킬을 만듭니다. 그 폴더에서 에이전트를 실행하면 서버를 모니터링하고 관리할 수 있습니다. astroctl 0.8.0부터 사용할 수 있습니다. [만드는 파일과 sudo 설정](../cli/docs/guide.ko.md#코딩-에이전트로-관리)

## 포트와 네트워크 경로

`astroctl cluster ports --context "$CTX"`에서 먼저 네임스페이스와 Service 이름을 확인합니다. `port`는 Service가 받는 포트이고 `targetPort`는 대상 Pod의 번호 또는 포트 이름입니다. 예를 들어 `factory-relay`의 `8777/UDP`는 `factory`라는 포트를 거쳐 릴레이 Pod의 `18777/UDP`에 도착합니다.

| 경로 | 포트와 용도 |
| --- | --- |
| 운영자 → Traefik → `astro-router/astro-api` | `443/TCP`에서 HTTPS를 종료하고 `/api`를 내부 `8080/TCP`로 보냅니다. `80/TCP`에는 토큰을 보내지 않습니다. |
| API → `astro-router/astro-router-control` | `8443/TCP`에서 mTLS로 수명 주기 요청을 처리합니다. |
| 제어기 → `astro-servers/{id}-checker` | `8443/TCP`는 mTLS로 보호된 상태 확인 전용입니다. |
| API → `astro-servers/{id}-checker` | `8444/TCP`는 별도의 mTLS 인증서를 쓰는 관리 경로입니다. |
| 체커 → 같은 Pod의 게임 | `127.0.0.1:1234/TCP`로 RCON 명령을 보냅니다. 외부로 열지 않습니다. |
| 정적 릴레이 → 게임 | 각 릴레이 Service가 `8777/UDP`로 받고 릴레이는 `factory`에 `18777/UDP`, `second`에 `18778/UDP`를 씁니다. 각 `{id}-game` Service와 Pod의 목적지 포트는 `8777/UDP`입니다. |
| 동적 등록 프로필 | 웹훅은 내부 `astro-admission`의 `443/TCP`에서 Pod의 `9443/TCP`로 연결됩니다. 릴레이가 제어기에 연결하는 포트는 `8445/TCP`, 동적 릴레이 준비 상태 확인은 `8446/TCP`입니다. |

기본 Service는 클러스터 내부에서 쓰는 `ClusterIP`입니다. `{id}-pods`는 Pod의 DNS 식별을 위한 헤드리스 Service로 `clusterIP: None`입니다. `NodePort`는 노드 주소의 포트를 Service로 연결하고, `hostPort`는 Pod가 배치된 노드의 포트를 사용합니다. `LoadBalancer`는 컨트롤러의 주소 할당 상태를 확인합니다. [K3s 기본 Traefik과 ServiceLB](https://docs.k3s.io/networking/networking-services)는 노드의 80·443 포트를 사용할 수 있습니다. [Kubernetes Service 문서](https://kubernetes.io/docs/concepts/services-networking/service/)

게임 UDP는 HTTPS Ingress를 통과하지 않습니다. [Direct v1](SPEC.md#direct-v1-workload-and-origin-binding)은 서로 다른 공인 IPv4 주소의 `8777/UDP`를 별도 릴레이로 전달합니다. [Playit v2](playit-endpoint-v2.md)는 할당받은 포트를 터널, 릴레이, 게임 Service, Pod, 광고 주소까지 동일하게 유지합니다. 예시 `35769/UDP`는 고정값이 아닙니다. Kubernetes에 표시되는 주소만으로 외부 방화벽과 NetworkPolicy가 의도대로 작동하는지 알 수 없습니다. 허용된 경로와 차단된 경로를 모두 확인하세요.

클러스터 제어용 포트는 별도로 관리합니다. 클러스터 내부의 DNS 조회에는 `53/UDP`와 `53/TCP`를 사용합니다. K3s API는 기본 `6443/TCP`, kubelet은 `10250/TCP`, 내장 etcd 고가용성 구성은 서버 간 `2379–2380/TCP`를 사용합니다. Flannel VXLAN의 `8472/UDP`는 노드 간 통신 전용입니다. 이 포트들을 게임 접속용으로 공개하지 마세요. [K3s 네트워크 요구 사항](https://docs.k3s.io/installation/requirements#networking)

## 배포 후 진단과 복구

```sh
astroctl doctor --context "$CTX"
astroctl cluster verify --context "$CTX"
kubectl --context "$CTX" -n astro-servers get pvc
```

| 관찰 결과 | 다음 확인 |
| --- | --- |
| Kubernetes `Forbidden` | 선택한 컨텍스트에서 `kubectl --context "$CTX" auth can-i list services --all-namespaces`처럼 거부된 리소스와 동작을 확인합니다. |
| TLS 오류 또는 `/api/me`의 `404` | 호스트명, 인증서 체인, Ingress의 `/api` 경로와 API 버전을 확인합니다. 구버전 게이트웨이는 먼저 갱신합니다. |
| API `401` 또는 `403` | `401`이면 파일과 토큰 교체 여부를, `403`이면 대상 서버의 권한을 확인합니다. |
| 작업 `404` 또는 `409` | `404`이면 서버와 작업 ID, 요청자 권한을 확인합니다. `409`이면 충돌한 키, 진행 중 작업 또는 점검 상태를 확인합니다. |
| `503` 또는 준비 지연 | 중지 여부, Pod, 체커와 제어기 상태, 인증서 및 NetworkPolicy를 확인합니다. |
| 노드 재시작 후 게임 Pod가 `Error`이고 `stage-stop` 로그에 `/hook/deno: Permission denied` | astroctl 0.2.0 이하로 준비한 배포 파일의 문제입니다. [초기화 명령을 갱신하고 실패한 Pod를 교체](../deploy/k3s/README.md#graceful-game-termination)합니다. 월드 PVC는 유지됩니다. |
| 상태는 `ready`인데 접속 실패 | 릴레이의 Service와 EndpointSlice, 터널 또는 로드 밸런서, 방화벽, PlayFab 등록을 점검하고 [실제 Steam 접속](live-worlds.md)을 따로 검증합니다. |

`factory`와 `second`는 처음에 복제본 0으로 준비됩니다. 첫 실행 전에는 PVC가 없을 수 있습니다. 실행 후에는 각각 `saved-factory-0`, `saved-second-0`에 월드를 보관하고 중지해도 PVC를 유지합니다. 게임의 `world`와 체커의 `checker` 하위 디렉터리를 구분하세요. 파일 백업은 [`astroctl restore`](#월드-백업과-복원)로 되돌립니다. PVC나 스냅샷을 직접 복원할 때는 대상 게임을 중지하고 서버와 PVC의 UID, 기존 쓰기 중단, 클러스터 외부 백업을 확인합니다. 기존 PVC를 삭제해 재생성하지 마세요.

단일 노드의 `local-path`는 해당 노드에 종속됩니다. 다중 노드의 `astro-worlds`는 별도로 검증한 복제형 CSI가 필요합니다. 이전 노드의 쓰기가 차단됐다는 증거가 없으면 다른 노드에 볼륨을 연결하지 마세요. [다중 노드 스토리지와 복구 절차](kubernetes-multinode.md#world-storage)

## 랙 신고 진단

다음 명령은 astroctl 0.9.0부터 사용할 수 있습니다. 게임 노드에서 관리 API와 같은 사이트의 컨텍스트를 지정하세요.

```sh
astroctl --json status factory
astroctl doctor --context "$CTX" --performance factory
astroctl --json doctor --context "$CTX" --performance factory --profile-fps --tunnel "$TUNNEL_IP"
```

접속자가 있을 때 `average_fps`가 30 근처면 외부 지연과 저장 시각을 함께 확인하세요. 빈 서버는 약 3 FPS가 정상입니다. `fps_history`에는 astro-checker와 astro-api v0.2.0이 필요합니다. astroctl 0.9.0 설치 스크립트는 두 이미지를 모두 사용합니다. 체커는 최근 한 시간 동안 접속자가 있는 표본만 모아 `fps_history`에 최저값·평균·표본 수와 최근 최대 12개를 보냅니다. 재시작하면 이력이 초기화됩니다. `last_saved_at`은 신뢰할 수 있는 저장 로그가 있을 때 표시합니다.

진단은 10초 간격으로 Linux cgroup v2와 /proc을 읽고 네 항목을 출력합니다. 선택한 파드의 게임 컨테이너 ID와 로컬 cgroup이 일치할 때만 호스트와 외부 경로를 측정합니다. API 프로필이 같은 사이트를 가리키는지 확인한 뒤 `--profile-fps`를 추가하면 해당 프로필의 FPS와 접속자 수를 함께 표시합니다. API 로그인, Pod 읽기 권한, 로컬 카운터, 센서 또는 ICMP 응답이 없으면 관련 항목에 측정 불가 또는 일부만 측정으로 표시합니다. 컨텍스트가 틀리거나 게임이 중지되어 아무것도 측정하지 못하면 종료 코드가 1입니다. 주의나 일부만 측정은 종료 코드를 바꾸지 않습니다.

- 서버 틱은 접속 중 FPS 25 미만, 가장 바쁜 게임 스레드 80% 이상, CPU 스로틀·OOM 종료 증가, BestEffort를 경고합니다. 기본 설치에서는 접속자가 없어도 `qos`가 `BestEffort`라서 `tick`이 `warning`이므로 랙을 진단할 때는 `thread_percent`, `throttled`, `oom_kill`도 확인하세요. BestEffort는 자원 경쟁 시 위험 신호입니다. `memory_psi_avg10`은 호스트 메모리 대기 시간 비율입니다.
- 서버 내부 경로의 `udp_errors`는 게임·릴레이·에이전트 네트워크별 InErrors, RcvbufErrors, SndbufErrors 증가량입니다. 각 값이 0이어도 패킷별 지연은 별도로 측정해야 합니다.
- 외부 지연은 게이트웨이와 1.1.1.1, 선택한 터널 IPv4에 각각 10회 ping을 보냅니다. ICMP 응답이 일부 유실되거나 최대 왕복 시간이 게이트웨이 20ms, 외부 100ms를 넘으면 경고합니다. WSL의 Windows 호스트나 일부 공유기처럼 게이트웨이가 ping에 전혀 답하지 않아도 그 게이트웨이를 거치는 대상이 응답하면 게이트웨이만 측정하지 못한 것으로 보고 일부만 측정으로 표시합니다. VPN이나 내부 네트워크처럼 다른 경로로 온 응답은 근거로 삼지 않고 경고를 유지합니다. ICMP와 실제 게임 UDP의 경로는 다를 수 있습니다.
- 호스트 발열은 열 스로틀 누적 시간 증가 또는 x86 패키지 온도가 임계값의 90%에 도달하면 경고합니다.

## 게임 자원 요청량

새 사이트에서는 `astroctl cluster install --game-cpu 500m --game-memory 1Gi`로 예시 값을 지정합니다. 생략하면 기존 구성을 유지합니다. 코어는 양의 정수 또는 m, 메모리는 양의 정수 Mi 또는 Gi 단위로 입력하세요. 새 프로비저닝 프로필에는 동일한 요청량을 적용하고 승인 템플릿과 API의 리비전을 함께 바꿉니다. 기존 등록이 참조하는 리비전은 유지하세요.

기존 정적 서버는 접속자를 확인해 중지한 뒤 `astroctl cluster upgrade factory --context "$CTX" --image "$IMAGE_DIGEST" --game-cpu 500m --game-memory 1Gi`로 미리봅니다. 현재 이미지를 유지할 때는 같은 다이제스트를 입력합니다. 변경할 때만 `--apply`를 추가합니다. 다음 서버 시작 시 파드가 다시 만들어집니다. 실행 중 템플릿 변경은 접속을 끊습니다.

기본 BestEffort 파드는 메모리 압박 시 먼저 종료될 수 있습니다. 게임 컨테이너에 요청량을 주면 기본 구성의 파드는 Burstable이 됩니다. 요청량이 노드 용량을 넘으면 스케줄링이 지연됩니다. Guaranteed에는 초기화 컨테이너를 포함한 각 컨테이너의 CPU와 메모리 요청량 및 같은 크기의 한도가 필요합니다. 낮은 CPU 한도는 틱 처리를 지연시키고 낮은 메모리 한도는 시작 중 OOM 종료를 일으킬 수 있습니다. 이 옵션은 한도를 추가하지 않습니다.
