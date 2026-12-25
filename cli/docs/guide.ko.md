# astroctl 운영 안내

관리 API에 연결할 때는 HTTPS 주소와 운영자가 발급한 토큰 파일이 필요합니다. K3s 자체를 조회하거나 변경할 때는 별도로 kubectl과 신뢰할 수 있는 kubeconfig가 필요합니다. API 사용자에게 클러스터 관리자 권한을 줄 필요가 없습니다.

## 시작하기

Node.js 22.14 이상과 @mirolab/astroctl 0.2.0 이상을 사용하세요.

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
astroctl cluster explain
```

도움말, 실행 결과, 오류 메시지는 사용자의 언어에 따라 한국어, 영어, 일본어로 나오며 기본은 영어입니다. WSL처럼 `LANG`이 `C.UTF-8`인 환경에서는 영어로 나옵니다. 언어를 직접 고르려면 `ASTROCTL_LANG`을 지정하세요. `KR`과 `JP`도 받아들입니다.

```sh
export ASTROCTL_LANG=ko      # en, ko, ja
astroctl --help
```

설치 경로는 `--home`, `ASTRONEER_HOME`, `~/.astroneer` 순으로 선택합니다. `init`은 안내 파일과 [코딩 에이전트용 파일](#코딩-에이전트로-관리)을 준비하고 이전 설정을 유지합니다. `--help`는 하위 명령에서도 사용할 수 있습니다. 자동화에는 `--json`과 종료 코드를 함께 사용하세요. JSON의 필드 이름과 상태 값은 언어와 관계없이 같지만 `findings`, `error` 같은 설명 문장은 언어에 따라 바뀌므로 문장 내용으로 판단하지 마세요. 실패 시에는 원인을 확인하고 특히 쓰기 요청의 중복 실행을 피하세요.

## K3s를 만든 직후

```sh
kubectl config get-contexts
CTX=my-k3s
astroctl doctor --context "$CTX"
astroctl cluster namespaces --context "$CTX"
astroctl cluster status --context "$CTX"
astroctl cluster ports --context "$CTX" --json
```

`cluster explain`은 연결 없이 기본 설계를 설명합니다. 나머지 명령은 지정한 컨텍스트를 읽습니다. 부분 조회 실패 시에도 확인된 정보는 유지하고 실패를 반환합니다. 노드와 StorageClass가 준비되었는지 먼저 확인하세요. 빈 K3s에서는 Astroneer 워크로드가 없어도 됩니다.

| 공간 | 역할 |
| --- | --- |
| default | 별도 공간을 선택하지 않은 리소스와 Kubernetes API Service |
| kube-system | CoreDNS, Traefik, ServiceLB와 스토리지 구성 요소 |
| kube-public, kube-node-lease | 공용 정보와 노드 생존 신호 |
| astro-router | API, 제어기, UDP 릴레이, 선택적 등록 웹훅과 Playit |
| astro-servers | 서버별 StatefulSet, 게임과 체커, Service 및 월드 PVC |

직접 만든 네임스페이스도 표시됩니다. `--namespace astro-servers`로 범위를 좁힐 수 있습니다. 전체 조회에는 namespaces, nodes, storageclasses, services, ingresses, pods, deployments, daemonsets, statefulsets, networkpolicies, persistentvolumeclaims 목록 권한을 사용합니다. Secret은 조회하지 않습니다. 권한 오류가 나면 `kubectl --context "$CTX" auth can-i list services --all-namespaces`처럼 해당 리소스를 확인하세요.

| 구간 | 기본 포트와 의미 |
| --- | --- |
| 관리자와 시스템 | K3s API 6443/TCP, DNS 53/UDP 및 TCP, kubelet 10250/TCP. 내장 etcd는 서버 간 2379·2380/TCP, Flannel VXLAN은 노드 간 8472/UDP를 사용합니다. |
| HTTPS 관리 | 외부 443/TCP → Ingress /api → 내부 astro-api 8080/TCP |
| 내부 mTLS | API → 제어기 8443, 제어기 → 체커 8443, API → 체커 8444/TCP |
| 게임 | UDP 릴레이 → 게임 Service → Pod. 정적 예제는 8777/UDP에서 릴레이의 18777 또는 18778로 전달합니다. Playit v2는 예약한 포트를 사용합니다. |
| RCON | 같은 Pod의 127.0.0.1:1234/TCP 전용 |
| 선택적 프로비저닝 | 웹훅 443 → 9443/TCP, 릴레이 → 제어기 8445/TCP, 릴레이 준비 상태 8446/TCP |

Service의 port와 대상 targetPort를 구분하세요. 이름으로 된 대상은 일치하는 Pod와 워크로드의 선언에서 추정합니다. ClusterIP는 내부, NodePort는 노드, LoadBalancer는 할당된 외부 또는 내부 주소를 확인합니다. hostPort는 Pod가 배치된 노드에서 사용합니다. 게임 UDP는 관리 Ingress를 통과하지 않습니다. 선언만으로 방화벽, NetworkPolicy, PlayFab 등록이나 Steam 접속 성공을 판단할 수 없습니다.

## 배포와 유지보수

```sh
astroctl cluster install
astroctl cluster deploy --context "$CTX" --overlay single-node-lifecycle
```

`install`은 패키지에 포함된 배포 파일을 홈 아래 cluster에 준비합니다. 기존 사본을 덮어쓰지 않습니다. Git이나 GitHub 접근 권한 없이 설치할 수 있습니다. 특정 커밋을 검토한 경우에는 --source PATH로 해당 사본을 선택할 수 있습니다. 사이트 설정, 백업과 자격 증명은 소스 트리 밖에 두세요. 기본 single-node는 관리 API가 없습니다. single-node-management는 API 조회, single-node-lifecycle은 시작·중지, single-node-lifecycle-relay는 내부 UDP 전달까지 포함합니다.

복사한 deploy/k3s/README.md를 따라 승인된 이미지와 실제 주소, 스토리지, 인증서, API 토큰 및 네트워크 정책을 준비하세요. 초기 배포 예시는 복제본 0을 사용합니다. 미리보기는 로컬 렌더링과 대상 리소스 이름을 확인하며 클러스터의 승인 여부를 보장하지 않습니다. 전용 신규 환경에서만 배포 명령에 `--apply`를 추가합니다. 생성은 원자적이지 않습니다. 실패하면 기존 리소스를 확인한 뒤 복구하세요. 프로비저닝 오버레이의 직접 적용은 차단됩니다.

```sh
astroctl cluster bootstrap --context "$CTX"
astroctl cluster verify --context "$CTX"
astroctl doctor --context "$CTX" --performance factory
astroctl cluster ports --context "$CTX" --namespace astro-servers
astroctl cluster upgrade factory --context "$CTX" --image "$APPROVED_GAME_IMAGE"
astroctl playit status --context "$CTX"
astroctl playit setup --context "$CTX" --secret-file /secure/playit
```

bootstrap은 기본 정적 registry.json을 기준으로 기존 상태를 유지하면서 누락된 상태만 생성합니다. 변경은 `--apply`가 필요합니다. 등록이 다르면 사이트 레지스트리와 일치시키세요. upgrade는 백업하고 중지한 정적 게임 한 대에 다이제스트로 고정한 이미지를 지정합니다. 0.10.0부터는 설치 스크립트로 만든 서버가 이전 이미지(`birdhimself/astroneer-server`)와 새 이미지(`astroneer-cluster/astroneer-game-server`) 사이를 오갈 수 있습니다. 필요하면 시작 명령도 두 이미지를 모두 켤 수 있게 함께 바꾸고, 미리보기의 `args`에 표시합니다. 되돌릴 때 쓰도록 미리보기의 `previous`를 기록하세요. [교체 순서](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/ubuntu-setup.ko.md#게임-이미지-교체) Playit 상태 확인은 해당 Secret 존재 여부만 봅니다. 키는 개인 파일에 16진수로 보관하세요. setup은 새 Secret만 생성합니다.

게임 노드에서 `doctor --performance`를 실행하면 10초 동안 서버 틱, 내부 경로, 외부 지연과 발열을 점검합니다. 게이트웨이와 1.1.1.1에 ping을 보내며 `--tunnel IPv4`로 터널 주소를 추가할 수 있습니다. 선택한 게임 컨테이너가 로컬 노드에서 확인되어야 측정하며, 확인하지 못하면 종료 코드가 1입니다. 관리 API 프로필과 K3s 컨텍스트가 같은 사이트인지 확인한 뒤 `--profile-fps`를 추가하면 FPS도 표시합니다. `--json status factory`의 `fps_history`는 접속자가 있는 표본의 최근 한 시간 통계입니다.

새 사이트의 `cluster install`과 중지된 정적 서버의 `cluster upgrade`에서는 `--game-cpu 500m --game-memory 1Gi`처럼 게임 컨테이너 요청량을 선택할 수 있습니다. 한도를 추가하지 않습니다. 파드가 다시 만들어지므로 업그레이드 전에 접속 종료를 확인하세요.

아래 절차는 CLI에 내장되어 있습니다. 인증서 발급에는 OpenSSL 3 이상과 별도 발급자 kubeconfig가 필요합니다. 예약 변경 전에 쓰기 주체를 중지하고 docs/provisioning.md의 선행 절차를 완료하세요. 인증서 발급은 대기 중인 등록에 대해 한 번 실행합니다.

```sh
astroctl cluster install --home ~/.astroneer-playit --public-ip "$PUBLIC_IP" --public-port "$PUBLIC_PORT" --origin-ip "$ORIGIN_IP"
astroctl cluster reservations --context "$CTX" --inventory "$INVENTORY" --registry "$REGISTRY"
astroctl certificate issue --context "$ISSUER_CONTEXT" --ca "$CA" --key "$SIGNING_KEY_FILE" --client-ca "$CLIENT_CA" --apply
```

## API 인증과 권한 확인

```sh
astroctl auth login --url https://astro.example.test --token-file /secure/operator --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
astroctl status factory
```

로그인 URL은 경로 없는 HTTPS 주소입니다. 공인 CA를 쓰면 `--ca`를 생략합니다. 토큰은 서버 관리자가 마련한 개인 파일에서 읽습니다. 본인 소유의 일반 파일에 POSIX 권한 600을 사용하고 Windows에서는 사용자별 ACL을 확인하세요. 토큰 자체는 명령행에 넣지 마세요. 로그인은 인증서와 GET /api/me를 검증한 뒤 auth.json에 주소와 파일 경로만 저장합니다. 인증에 실패해도 기존 프로필은 유지됩니다.

list에는 등록 전 미리 부여한 권한도 표시됩니다. view는 조회, operate는 조회와 조작, servers:create는 서버 생성 권한입니다. 실제 등록과 준비 여부는 별도로 확인하세요. 구버전 API의 /api/me가 404라면 게이트웨이 이미지를 먼저 갱신하세요. 401은 토큰, 403은 권한, 404는 대상과 작업 소유자, 409는 요청 충돌 또는 준비 상태, 503은 체커 중지나 서비스 장애를 확인하세요.

토큰 교체 시 관리자는 API Secret과 설정을 갱신하고 API Pod를 교체합니다. 이전 토큰의 거절을 확인하세요. 같은 경로의 새 토큰은 다음 실행에서 다시 읽습니다. `astroctl auth logout`은 로컬 프로필만 삭제합니다.

## 서버 관리

```sh
astroctl create factory --key create-factory-1 --wait
astroctl start factory --key start-factory-1 --wait
astroctl players factory
astroctl saves factory
astroctl save factory --wait
astroctl operation factory "$OPERATION_ID"
astroctl stop factory --wait
```

create는 동적 생성이 활성화된 사이트의 새 ID에만 사용합니다. 기존 서버는 start부터 실행하세요. 상태 변경 시 키를 생략하면 자동으로 생성됩니다. 같은 요청의 재시도에는 처음 쓴 키를 유지합니다. `--wait`의 기본 제한은 600초이며 `--timeout`으로 조정합니다. 접수와 완료를 구분하고, 응답이 불확실하면 먼저 작업 ID를 조회하세요.

`restart`는 중지 성공 후 시작합니다. 키를 지정한다면 원래 키를 동일하게 유지하세요. `shutdown`은 게임 프로세스 종료 명령이라 다시 기동될 수 있습니다. 접속자 관리에는 `kick factory <player-id>`, `category factory <player-name> whitelisted`, `whitelist factory on`을 씁니다. `category`에는 영문, 숫자, ASCII 기호로 된 이름만 쓸 수 있습니다. 게임 콘솔이 한글 이름을 `???`로 읽기 때문입니다. `world create factory MyWorld`와 `world load factory MyWorld`는 실행 전 저장 상태를 확인하세요.

## 서버 관리자 등록

```sh
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context "$CTX"
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context "$CTX" --apply
astroctl admin factory <번호> --context "$CTX" --remove --apply
```

Steam 프로필의 17자리 번호나 URL로 관리자를 등록합니다. `https://steamcommunity.com/id/<이름>` 형식의 URL도 사용할 수 있으며, 이때만 Steam에서 번호를 조회합니다. 표시 이름은 다른 사람과 겹칠 수 있어 받지 않습니다. 한 번도 접속하지 않은 사람의 번호도 받지만, 실제 게임에서는 접속한 적이 있는 계정으로만 확인했습니다.

첫 번째 명령은 등록할 계정과 진행 순서만 보여 줍니다. `--apply`를 추가하면 서버를 중지하고 설정 파일에 등록한 뒤 다시 시작합니다. 몇 분 동안 접속할 수 없으며, 접속자가 있으면 실행하지 않습니다. 중지된 서버는 등록한 뒤에도 중지된 상태로 둡니다.

등록한 사람이 접속한 뒤 게임 메뉴에 **Server Admin**이 보이는지 확인하세요. 등록에는 Steam 번호로 계산한 게임 내부 ID를 사용합니다. 내부 ID가 2^63보다 큰 계정은 전체의 절반쯤이며 아직 실제 게임에서 확인하지 못했습니다. 명령은 성공했는데 메뉴가 보이지 않으면 [이슈](https://github.com/astroneer-cluster/astroneeer-cluster/issues)로 알려 주세요. `--remove`는 관리자의 등급을 `Unlisted`로 바꿉니다. 화이트리스트를 켠 서버에서는 접속도 할 수 없게 됩니다. 소유자이거나 차단된 사람처럼 등급이 관리자가 아니면 바꾸지 않습니다.

## 백업과 복원

```sh
astroctl backup factory --context "$CTX"
astroctl restore factory --context "$CTX" --file ~/.astroneer/backup/factory-20261225-150405.tar.gz
astroctl restore factory --context "$CTX" --file ~/.astroneer/backup/factory-20261225-150405.tar.gz --apply
```

`backup`은 월드를 `~/.astroneer/backup/서버ID-날짜-시각.tar.gz` 파일 하나로 저장합니다. 실행 중인 서버는 먼저 저장하고, 게임을 멈추지 않습니다. 저장을 확인하지 못하면 백업을 만들지 않습니다. 마지막 저장을 그대로 백업하려면 `--no-save`, 다른 곳에 저장하려면 `--file`을 지정하세요. 서버 비밀번호가 들어 있으니 공유하지 말고 다른 컴퓨터에도 복사해 두세요.

`restore`는 먼저 백업에 든 저장 목록과 진행 순서만 보여 줍니다. `--apply`를 추가하면 다음 순서로 복원합니다.

1. 접속자가 있거나 접속자를 확인할 수 없으면 멈춥니다. 게임이 응답하지 않으면 먼저 `astroctl stop factory --wait`로 중지하세요.
2. 실행 중인 서버를 중지합니다.
3. 현재 월드를 `서버ID-before-restore-날짜-시각.tar.gz`로 백업합니다.
4. 저장된 게임을 백업의 것으로 교체합니다. 서버 이름, 비밀번호 같은 설정은 현재 값을 유지합니다.
5. 실행 중이던 서버를 다시 시작하고, 복원한 저장의 이름이 활성 저장인지 확인합니다.

교체하기 전에 실패하거나 Ctrl+C를 누르면 월드는 그대로이고 서버를 다시 시작합니다. 오류에는 월드가 바뀌었는지와 서버의 현재 상태가 나옵니다. 잘못 복원했다면 3번에서 만든 파일로 다시 복원하세요. 중지된 서버는 복원한 뒤에도 중지된 상태로 둡니다. 삭제 스크립트가 만든 `worlds-*.tar.gz`도 사용할 수 있습니다. 다른 서버의 월드를 가져오려면 `--from`에 백업에 든 서버 ID를 지정합니다.

두 명령은 클러스터에 `서버ID-world-copy` Pod를 잠시 만들고 끝나면 지웁니다. 실행 중인 서버에는 API 로그인도 필요합니다.

## CSI 스냅샷

```sh
astroctl backup factory --context "$CTX" --snapshot factory-before-update --snapshot-class "$SNAPSHOT_CLASS"
astroctl restore factory --context "$CTX" --snapshot factory-before-update --claim recovered-factory
```

`--snapshot`을 지정하면 파일 대신 CSI 스냅샷을 사용합니다. CSI 스냅샷 API와 호환 드라이버가 필요합니다. 기본 local-path에는 이 기능이 없습니다. 스냅샷은 같은 스토리지에 있으므로 파일 백업도 유지하세요. 점검 시간 동안 기존 작성자를 차단하고 게임과 제어기의 재시작을 막으세요. 조회 검사는 잠금을 제공하지 않습니다. 각 명령은 먼저 계획을 보여줍니다. 검토 후 `--apply`를 추가하고 생성된 스냅샷의 readyToUse, 새 PVC의 바인딩과 내용을 별도로 확인합니다. 원본 PVC의 UID와 스냅샷이 일치해야 하며 기존 월드 연결을 바꾸지 않습니다. 원본을 삭제하지 마세요.

## 코딩 에이전트로 관리

Claude Code, Codex, Antigravity(`agy`)로 서버를 모니터링하고 관리할 수 있습니다. 이 프로그램들은 따로 설치하세요. `agy`는 공식 문서의 경로에 맞췄지만 아직 직접 시험하지 않았습니다. `astroctl init`이 설치 경로에 다음 파일을 만듭니다.

| 파일 | 내용 |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | 에이전트가 지킬 규칙. 명령은 `astroctl --help`로 익히고, 변경 전에는 승인을 받습니다. |
| `.agents/skills`, `.claude/skills` | 조회만 하는 `astroneer-monitor`와 변경을 맡는 `astroneer-manage` 스킬 |
| `.agents/askpass` | `sudo -A`에 암호를 전달하는 프로그램. `.env`의 `SUDO_PASSWORD`를 읽습니다. |

```sh
astroctl init
cd ~/.astroneer
claude        # 또는 codex, agy
```

astroctl을 업데이트한 뒤 `astroctl init`을 다시 실행하면 새 버전으로 바뀝니다. 직접 고친 파일은 그대로 두고 이름을 알려 줍니다. 지운 파일은 다시 만듭니다.

`.env`는 자동으로 만들지 않습니다. K3s 재시작처럼 `sudo`가 필요한 작업까지 맡길 때만 `SUDO_PASSWORD=암호` 한 줄로 직접 만들고 권한을 600으로 제한하세요. 암호를 따옴표로 감싸지 마세요. 이 파일이 있으면 에이전트가 관리자 권한으로 명령을 실행할 수 있습니다.

## 참고 자료

[K3s 접근 권한](https://docs.k3s.io/cluster-access) · [K3s 네트워크](https://docs.k3s.io/installation/requirements#networking) · [Service와 포트](https://kubernetes.io/docs/concepts/services-networking/service/) · [볼륨 스냅샷](https://kubernetes.io/docs/concepts/storage/volume-snapshots/)
