# 아스트로니어 클러스터 통합 SPEC

## 서비스 배치

| 구성 요소 | 네임스페이스와 책임 |
| --- | --- |
| `astro-api` | `astro-router` 네임스페이스의 별도 Pod. HTTPS 사용자 인증, 서버별 인가와 관리 API 라우팅을 담당합니다. |
| `astro-router control` | `astro-router` 네임스페이스. 등록된 StatefulSet의 `scale`과 기동·정지, 복구를 담당합니다. |
| `astro-router relay` | `astro-router` 네임스페이스. 게임 UDP를 내부 Service로 전달합니다. Kubernetes 리소스 변경 권한 없이 실행합니다. |
| 게임 + `astro-checker` | `astro-servers` 네임스페이스의 서버별 StatefulSet. 실행 중인 서버는 Pod 한 개이며 전용 게임과 체커 컨테이너가 루프백을 공유합니다. |

관리 HTTPS는 `astro-api`로, 게임 UDP는 릴레이로 들어옵니다. 체커는 내부 `ClusterIP`로만 접근합니다. NetworkPolicy로 `astro-api`와 제어·릴레이에 필요한 연결만 허용하고, 체커는 내부 호출의 신원과 관리·읽기 권한을 각각 검증합니다. RCON은 게임 Pod 루프백의 `1234/TCP`를 사용합니다. Kubernetes RBAC는 제어 ServiceAccount에 등록된 StatefulSet의 조회·스케일에 필요한 범위만 부여합니다.

## 공통 관리 계약

| 공개 경로 | 내부 요청 |
| --- | --- |
| `GET /api/{server}/status` · `/players` · `/saves` | 해당 체커의 조회 API |
| `POST /api/{server}/start` · `/stop` | 라우터 제어 API의 서버 기동·정지 |
| `POST /api/{server}/actions` | 해당 체커의 정의된 RCON 작업 접수 |
| `GET /api/{server}/operations/{id}` | 작업 소유 서비스에서 결과 조회 |

`server`에는 사전에 등록한 불변 서버 ID를 사용합니다. 관리 요청에서 경로나 원격 URL을 임의로 지정할 수 없습니다. 인증 실패는 `401`, 권한 거부는 `403`, 누락된 등록이나 작업은 `404`, 충돌은 `409`, 서비스 일시 장애는 `503`으로 구분합니다. 새 비동기 작업에는 `202`와 조회 가능한 작업 참조를 반환합니다. 동일 요청의 재접수에는 기존 작업을 반환합니다. 작업 참조는 서버와 작업 소유 서비스를 식별해야 합니다.

게임 기동은 StatefulSet을 `1`로 설정한 뒤 현재 Pod에서 나온 최신 체커 `/status`를 확인합니다. `ready`, UDP 바인딩, RCON 응답과 월드 이름을 함께 검사합니다. PlayFab 등록과 실제 외부 접속은 별도 확인 항목입니다. 정지는 StatefulSet을 `0`으로 조정하며 서버의 PVC를 보존합니다. Docker나 Kubernetes가 이미 복구하는 중이면 중복 기동·재시작을 피합니다.

## 게임 라우팅과 보관

- 라우터의 게임 대상은 수신 `IP:포트` 또는 로드밸런서가 이를 매핑한 라우터의 전용 수신 포트로 선택합니다. 두 다른 DNS 이름이 같은 IP와 UDP 포트를 가리키면 둘을 구별할 수 없습니다. 게임 Pod 내부 포트는 서버별 네임스페이스에서 `8777/UDP`로 유지할 수 있습니다.
- 서버별 PVC는 게임의 `Astro/Saved`를 보관합니다. 서로 다른 세계가 하나의 볼륨을 공유하지 않습니다. StatefulSet 스케일 다운 때 PVC를 보존하고, 운영자 삭제와 백업은 별도 수명으로 관리합니다.
- 단일 K3s의 `local-path`는 같은 노드에서 재기동할 때 사용합니다. 멀티노드는 이동 가능한 복제 CSI 볼륨을 사용하고, 이전 게임 Pod의 쓰기가 차단된 뒤 다른 노드에 볼륨을 연결합니다. 제어 리더는 Kubernetes `Lease`로 중복 실행을 방지합니다.

상세 토폴로지는 [HTML 구성도](astroneer-k3s-architecture.html), [라우팅 설계](server-routing-and-lifecycle.md), [멀티노드 운영](kubernetes-multinode.md)에 있습니다.
