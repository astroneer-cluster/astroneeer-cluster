# 멀티노드 Kubernetes 운영 설계

단일 K3s와 멀티노드 Kubernetes에 같은 서버 모델을 사용합니다. `astro-router` 네임스페이스에는 `astro-api`와 라우터를 두고, `astro-servers`에는 서버마다 StatefulSet 하나와 PVC 하나를 둡니다. 게임과 Rust 체커는 한 Pod를 공유합니다. **멀티노드에서 복제할 대상은 API, 제어 서비스와 저장 볼륨입니다. 같은 월드를 실행하는 게임 Pod는 서버당 최대 하나로 유지합니다.** [Kubernetes StatefulSet](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/)

## 배치와 장애 복구

| 구성 요소 | 멀티노드 기준 |
| --- | --- |
| **Kubernetes API** | K3s의 내장 etcd로 고가용성을 구성한다면 서로 다른 장애 영역에 서버 노드 3개를 배치합니다. 관리형 Kubernetes에서는 제공하는 고가용성 제어 평면을 사용합니다. 워커 수와 제어 평면·저장 복제본 수를 별개로 산정합니다. [K3s 내장 etcd 고가용성](https://docs.k3s.io/datastore/ha-embedded) |
| **`astro-api`** | Deployment 복제본을 2개 이상 두고 `kubernetes.io/hostname` 기준으로 분산합니다. 하나의 HTTPS Ingress와 Service를 사용합니다. 세션은 여러 복제본에서 검증 가능한 서명 토큰이나 공용 세션 저장소를 사용합니다. 서버별 인증·인가와 `/api/{서버명}/…` 계약은 그대로 유지합니다. [Kubernetes Pod 분산 배치](https://kubernetes.io/docs/concepts/scheduling-eviction/topology-spread-constraints/) |
| **라우터 제어** | 제어 루프를 두 노드에 배치하고 Kubernetes `Lease`로 리더를 선출합니다. 리더만 등록된 StatefulSet의 `scale` 서브리소스를 조작합니다. 목표 상태와 운영자 정지·점검 상태를 Kubernetes API에 저장합니다. 리더가 바뀌면 현재 리소스와 진행 중 작업을 다시 확인합니다. 제어 프로세스 로컬 SQLite를 공유 작업 큐로 사용하지 않습니다. [Kubernetes Lease](https://kubernetes.io/docs/concepts/architecture/leases/), [Kubernetes RBAC](https://kubernetes.io/docs/reference/access-authn-authz/rbac/) |
| **게임 UDP 릴레이** | 첫 배포는 활성 릴레이 Pod 1개를 사용하고 장애 시 다른 노드에서 다시 띄웁니다. 게임별 수신 IP와 `8777/UDP`를 고정하고 로드밸런서 서비스가 각 라우터 수신 포트로 전달합니다. 릴레이와 노드가 교체되면 진행 중 UDP 세션은 끊길 수 있습니다. 멀티 릴레이 도입 시에는 패킷 흐름의 일관된 분배와 장애 후 클라이언트 재접속을 별도로 검증합니다. [MetalLB L2 장애 전환](https://metallb.io/concepts/layer2/) |
| **게임과 체커** | 서버마다 `replicas: 0` 또는 `1`을 사용합니다. 노드 장애 시 게임과 체커를 같은 새 Pod에 배치하고 기존 PVC를 연결합니다. 서비스는 고정 DNS 이름을 사용합니다. 같은 네임스페이스의 `astro-router`와 `astro-api`에 서로 다른 ServiceAccount와 NetworkPolicy를 적용해 필요한 API·UDP 접근만 허용합니다. |

라우터는 Kubernetes의 Pod 및 볼륨 상태와 새 체커의 건강 상태를 함께 확인합니다. Pod가 다른 노드로 이동 중일 때 이전 체커 스냅샷이나 `Running` 상태만으로 게임 트래픽을 열지 않습니다. 현재 Pod의 기동 이후 검사에서 게임 UDP 수신, RCON 응답, 월드 로드가 모두 확인돼야 준비 상태로 전환합니다. PlayFab 등록과 외부 게임 입장 여부도 별도로 확인합니다.

## 월드 저장소

- **단일 노드**는 서버별 `local-path` PVC로 시작할 수 있습니다. 해당 PVC는 데이터를 가진 노드에 묶이므로, 같은 클러스터에 노드를 추가해도 게임이 그 볼륨을 다른 노드에 연결할 수 없습니다. [K3s 로컬 스토리지](https://docs.k3s.io/add-ons/storage)
- **멀티노드**는 Longhorn 등 다른 노드에서 다시 연결할 수 있는 CSI 스토리지를 선택합니다. 예를 들어 저장 복제본 3개를 서로 다른 저장 노드에 배치합니다. 같은 월드는 한 게임 Pod만 쓰며, 선택한 CSI와 버전이 지원할 경우 `ReadWriteOncePod`를 적용합니다. `ReadWriteOnce`는 같은 노드의 여러 Pod가 사용할 수 있으므로 StatefulSet의 단일 실행과 볼륨 쓰기 보호를 함께 확인합니다. [Longhorn 복제 저장소](https://longhorn.io/docs/), [Kubernetes PVC 접근 모드](https://kubernetes.io/docs/concepts/storage/persistent-volumes/#access-modes)
- **보존과 전환**은 서버별로 진행합니다. StatefulSet을 내렸을 때 PVC를 유지하고, 필요하면 `Retain` 회수 정책을 적용합니다. 기존 로컬 PVC는 게임을 정상 정지하고 `Astro/Saved`를 백업한 뒤 새 StorageClass의 PVC에 복원합니다. 월드·설정·권한을 확인한 후 새 Pod를 기동합니다. 이전 노드에서 기존 게임이 아직 실행 중일 수 있으면 먼저 쓰기 권한이 차단됐는지 확인한 뒤 볼륨을 다시 연결합니다. [StatefulSet 볼륨 보존](https://kubernetes.io/docs/concepts/workloads/controllers/statefulset/#persistentvolumeclaim-retention), [StatefulSet 강제 삭제 시 데이터 위험](https://kubernetes.io/docs/tasks/run-application/force-delete-stateful-set-pod/)
- 스토리지 복제와 별도로 클러스터 외부에 월드 백업을 보관합니다. 게임이 저장한 시점까지 복구할 수 있으므로, 허용 가능한 데이터 손실 시간과 재접속 시간은 저장 주기와 장애 시험에서 산정합니다.

## 전환 확인표

| 시험 | 확인 기준 |
| --- | --- |
| 게임 노드 장애 | 기존 게임의 볼륨 쓰기가 중지된 뒤 다른 노드에서 같은 PVC를 연결합니다. 새 체커 검사 후 이전 월드로 재접속합니다. 다른 게임 인스턴스의 월드는 그대로 유지됩니다. |
| `astro-api`·제어 리더 노드 장애 | `astro-api` 복제본이 HTTPS 요청을 계속 처리하고, 제어 리더가 바뀌어도 기동 요청 하나에 동일 게임이 중복 생성되지 않습니다. 운영자가 정지한 서버는 그 상태를 유지합니다. |
| UDP 진입점과 릴레이 장애 | 수신 IP와 외부 `8777/UDP`는 유지되며 릴레이 복구 후 재접속이 올바른 서버로 전달됩니다. 실제 Steam 클라이언트로 중단 시간과 재접속을 확인합니다. |
| 볼륨·백업 복원 | 클러스터 밖의 백업에서 새 PVC로 월드와 설정을 복원하고 기존 PlayFab 공개 주소로 정상 등록되는지 확인합니다. |
| 네임스페이스 접근 | `astro-api`만 인가된 체커 관리 API를 호출하며, 라우터는 지정한 헬스 조회와 게임 UDP만 사용할 수 있습니다. 클러스터 외부에서는 체커에 직접 접속할 수 없습니다. |

현재 구성도에서는 이 배치를 확장안으로 표시합니다. Kubernetes 멀티노드의 실제 장애 전환과 스토리지 이전은 위 확인표를 통과한 뒤 운영에 적용합니다.
