# Rust astro-router 개발 계획

`astro-router`는 상시 실행되는 서비스입니다. 등록된 아스트로니어 서버의 기동·정지·복구를 관리하고, 서버별 Rust `checker`에서 게임 준비 상태를 확인합니다. UDP 라우팅은 목적지 `IP:포트`를 기준으로 여러 서버에 게임 트래픽을 전달합니다. 공인 IPv4가 서버별로 있으면 각 서버가 `8777/UDP`를 사용하고, 하나를 공유하면 `8777/8778`처럼 공개 포트를 구분합니다. [라우팅과 자동 기동 사전 검증](server-routing-and-lifecycle.md)

첫 출시에는 **인증된 요청으로 정지 서버 기동, 실행이 필요한 서버 복구, 체커 기반 준비 판정**을 포함합니다. 다음 단계에서 UDP 릴레이를 붙여 같은 포트의 두 서버를 시험합니다. **게임 접속만으로 기동**하는 기능은 미등록 서버에도 실제 클라이언트가 UDP를 보내는지 확인한 뒤 활성화합니다.

배포는 단일 K3s부터 Kubernetes API, 서버별 StatefulSet과 PVC, 서비스 DNS를 사용합니다. Compose 어댑터는 로컬 통합 시험과 기존 인스턴스 호환에 사용합니다. 멀티노드에서 `astro-api`와 제어 루프의 분산 배치, UDP 복구, 볼륨 재연결에 적용할 조건은 [멀티노드 Kubernetes 운영 설계](kubernetes-multinode.md)에 정리했습니다.

## 구성과 코드 위치

```mermaid
flowchart LR
    OP["운영자 또는 관리 UI"]
    CL["아스트로니어 클라이언트"]
    API["Kubernetes API"]
    subgraph ROUTER["astro-router 네임스페이스"]
        ADMIN_API["astro-api Pod<br/>사용자 인증 · 서버별 API"]
        CTRL["astro-router 제어 Pod<br/>서버 상태 · 기동 작업"]
        RELAY["astro-router relay<br/>목적지 IP:포트별 UDP 전달"]
    end
    subgraph GAMEPOD["astro-servers 네임스페이스 · 서버별 Pod"]
        CHK["checker"]
        GAME["Astroneer 전용 서버"]
    end
    OP -->|"HTTPS"| ADMIN_API
    ADMIN_API -->|"/api/{서버명}/…"| CHK
    ADMIN_API -->|"기동 · 정지"| CTRL
    CTRL -->|"내부 /status"| CHK
    CTRL -->|"등록된 StatefulSet scale"| API
    CHK -->|"공유 루프백 RCON"| GAME
    CL -->|"공개 UDP"| RELAY
    RELAY -->|"내부 UDP"| GAME
    RELAY -->|"상태 조회 · 기동 요청"| CTRL
```

| 경로 | 책임 |
| --- | --- |
| `astro-router/src/config.rs` | 서버 ID, StatefulSet 이름, 체커와 게임의 내부 Service, 공개 수신 주소와 기동 정책을 등록합니다. Compose 모드는 프로젝트 경로와 체커 소켓을 사용합니다. 중복 ID와 동일한 공개 `IP:포트`를 시작 시 검증합니다. |
| `astro-router/src/kubernetes.rs`, `compose.rs` | Kubernetes 배포에서 등록된 StatefulSet·Pod를 조회하고 `scale` 서브리소스로 0 ↔ 1을 조정합니다. 기존 Compose 호환 경로는 등록된 프로젝트에만 제한 시간을 둔 명령을 실행합니다. |
| `astro-router/src/checker.rs` | 내부 헬스 API 또는 `checker.sock`의 `GET /status`를 조회하고, 유휴 종료 단계에서 `GET /players`를 추가합니다. 서버 ID와 응답 시각을 검증합니다. |
| `astro-router/src/lifecycle.rs`, `state.rs` | 서버별 상태 전이, 작업 중복 제거, 복구 간격과 정지·점검 상태를 관리합니다. 단일 프로세스 모드는 자체 SQLite를 사용할 수 있습니다. 멀티노드의 목표 상태와 운영자 의도는 Kubernetes API에 저장하고, 여러 제어 복제본을 쓸 때는 작업 이력도 공유 가능한 저장소를 사용합니다. |
| `astro-router/src/api.rs` | Axum으로 `astro-api`가 호출하는 내부 제어 API를 제공하고, Compose 모드에서는 Unix 소켓을 사용합니다. 작업 상태는 조회로 제공하고, 관리 화면 연동 단계에서 SSE를 추가합니다. |
| `astro-router/src/relay.rs` | `tokio::net::UdpSocket`으로 트래픽을 전달합니다. 공개 UDP 릴레이 프로세스에는 Docker 권한을 부여하지 않습니다. |
| `astro-api/` | 외부 HTTPS 관리 API를 제공하는 Rust 크레이트입니다. 세션·토큰과 서버별 권한을 확인하고 `/api/{서버명}/…` 요청을 내부 체커 또는 라우터 제어 API로 전달합니다. |
| `servers/_template/`, `docs/` | 기존 직접 게시 설정을 첫 출시에서 사용합니다. 릴레이를 배치하는 서버에만 내부 엔드포인트와 실행 예시를 추가합니다. |

`astro-router/`와 `astro-api/`는 `astro-checker/`와 같은 수준의 Rust 크레이트로 구성합니다. Kubernetes에서는 `astro-api`와 라우터의 제어·릴레이를 `astro-router` 네임스페이스에서 별도 Pod로 운영합니다. `astro-api`의 HTTPS 진입점에서 사용자를 인증하고, 체커에는 내부 Service로만 접근합니다. 제어 프로세스에 등록된 StatefulSet을 조정하는 권한을 주고, 공개 UDP 릴레이는 별도 계정에서 실행합니다. Compose 환경에서는 호스트 서비스와 Unix 소켓을 사용합니다.

## 제어 API와 판정 규칙

| API | 동작 |
| --- | --- |
| `GET /servers` · `GET /servers/{id}` | 등록된 서버와 정책, Kubernetes 또는 Compose의 실행 상태, 마지막 체커 검사, 현재 작업과 장애 사유를 조회합니다. |
| `POST /servers/{id}/start` · `POST /servers/{id}/stop` | 새 작업은 `202`와 작업 ID를 반환합니다. 같은 서버에서 같은 작업이 진행 중이면 기존 ID를 반환하고, 반대 작업은 충돌로 응답합니다. 이미 원하는 상태면 기동·정지 명령을 다시 실행하지 않습니다. |
| `GET /operations/{id}` | `queued`, `running`, `succeeded`, `failed`, `interrupted`와 결과 사유를 조회합니다. 서비스 재기동 후 진행 중이던 작업은 실제 Pod 또는 컨테이너와 체커 상태를 확인해 정리합니다. |

- **정책과 실제 상태**. `always_on`은 장애 후 복구하고, `on_demand`는 시작 요청을 기다립니다. 운영자가 명시적으로 정지하거나 점검 모드로 전환하면 그 의도를 저장하고, 서비스 재시작 후에도 유지합니다. API의 `start`가 점검 상태를 암묵적으로 해제하지 않도록 합니다.
- **기동과 복구**. Kubernetes에서는 StatefulSet과 Pod를 조회해 실행이 필요한 서버의 복제본을 `1`로 설정합니다. Compose 모드에서는 `docker compose ps`를 확인한 뒤 필요하면 게임과 체커를 같이 올립니다. 플랫폼이 이미 새 Pod를 배치하거나 재시작 중이면 기다립니다. 게임은 살아 있고 체커만 접근할 수 없으면 체커 상태를 우선 확인합니다. 반복 실패 시 지연 시간을 늘리고 시도 한도를 넘으면 장애를 표시합니다.
- **기동 완료**. `/status`가 같은 서버 ID를 보고하고, 그 검사 시각이 현재 게임 기동 이후이며 최신이어야 합니다. `local.state=ready`, `udp_bound=true`, `rcon_responded=true`, 비어 있지 않은 `world.name`을 확인합니다. PlayFab 등록과 외부 월드 입장은 별도의 정보로 표시합니다. `/readyz`의 일시적인 `200`만으로 작업을 완료하지 않습니다.
- **권한**. `astro-api`에서 사용자와 서버별 운영 권한을 확인하고, Compose 모드에서는 Unix 소켓 연결 권한으로 운영자를 확인합니다. API는 등록된 서버 ID를 사용합니다. 릴레이에는 상태 조회와 정해진 서버 ID의 기동 요청만 허용합니다. RCON 접근과 게임 명령은 기존 체커가 담당합니다.

## 구현 순서와 완료 기준

| 단계 | 작업 | 완료 기준 |
| --- | --- | --- |
| **1. 서버 등록과 상태 조회** | 크레이트, 설정 검증, Kubernetes·체커 조회 어댑터, `astro-api` 조회 API를 작성합니다. | 두 StatefulSet의 상태와 검사 시각을 구분합니다. 체커 연결 실패 또는 오래된 검사 값을 서버 정지로 오판하지 않습니다. |
| **2. 기동·정지·자동 복구** | 작업 저장, 서버별 직렬 실행, 기동 기한, 재시도 한도, 운영자 정지·점검, 단일 K3s 실행 예시를 추가합니다. | 두 동시 시작 요청이 같은 작업으로 합쳐지고, 게임과 체커가 들어 있는 Pod가 하나만 올라옵니다. 최신 검사 후에만 `ready`를 표시합니다. 의도적 정지는 라우터 재기동 후에도 유지되며, 게임 장애와 체커 장애를 구분합니다. **첫 출시 범위입니다.** |
| **3. 같은 포트 UDP 전달** | `relay` 모드에서 공개 수신 소켓별로 내부 백엔드를 연결합니다. 서버별로 클라이언트 주소와 포트를 구분해 왕복 전달하고, 세션 수와 유휴 시간을 제한합니다. | 모의 백엔드 두 개로 `IP A:8777 → A`, `IP B:8777 → B`를 검증합니다. 응답은 원래 접속한 주소와 포트에서 나와야 합니다. 실제 Steam 클라이언트 두 개가 올바른 월드에 입장하고 두 PlayFab 등록이 유지되는지 확인합니다. |
| **4. 게임 접속 시 기동** | 정지 또는 미등록 서버에 클라이언트가 보낸 첫 패킷을 관찰합니다. 패킷이 확인되는 환경에서만 선택적으로 기동을 연결합니다. 발신원과 서버별 요청을 제한하고, 기동 중 패킷은 버린 뒤 클라이언트 재시도로 연결합니다. | 반복 패킷이 기동 한 번만 일으키고, 점검 중이거나 기동 한도에 도달한 서버는 깨우지 않습니다. Steam 클라이언트가 기동 후 실제 월드에 입장합니다. 첫 패킷이 오지 않는 환경은 관리 API로 기동합니다. |
| **5. 유휴 종료** | 최신 `/players` 응답이 연속으로 빈 배열인 시간만 셉니다. 종료 직전 입장을 제어하고 플레이어와 관리 작업을 재확인합니다. | 조회 실패, 새 접속 또는 작업이 있으면 종료를 취소합니다. 저장, 정상 종료, 재기동 후 월드 진행 상태 보존을 실제 서버에서 확인한 뒤 서버별로 활성화합니다. |

단계 1과 2를 먼저 통합합니다. 단계 3의 모의 UDP 시험은 모듈 개발 중 병행할 수 있습니다. 공개 릴레이 배포 전에는 **런처가 시작 시 수행하는 UDP 검사**가 릴레이를 거쳐 통과하는지 확인해야 합니다. `ready` 전 패킷 차단으로 포트 검사와 기동이 서로 기다리는 경우에는 직접 게시 구성을 유지하고, 검사용 패킷 전달 경로와 실제 접속 정책을 시험합니다. [런처 네트워크 검사와 남은 시험](server-routing-and-lifecycle.md#접속-시-기동과-유휴-종료)

## 검증 방법

- **Rust 단위 테스트**. 설정 충돌, 오래된 체커 응답, 기동 기한, 중복 작업, 정책에 따른 복구·정지 상태 전이를 검증합니다. `cargo fmt --check`, `cargo test --locked`, `cargo clippy --all-targets --locked -- -D warnings`를 통과시킵니다.
- **Docker 통합 테스트**. UDP 및 RCON 모의 서버와 기존 체커를 두 Compose 프로젝트에 띄웁니다. 게임만 정지, 체커만 정지, RCON만 실패, 두 서비스 모두 정지, 라우터 재시작을 각각 재현합니다. 한 서버를 정지하거나 복구할 때 다른 서버의 소켓과 라우팅이 영향을 받지 않아야 합니다.
- **멀티노드 Kubernetes 통합 테스트**. 볼륨 이전, `astro-api`와 제어 리더의 노드 장애, UDP 재접속, 외부 백업 복원, 네임스페이스 권한을 검증합니다. [멀티노드 전환 확인표](kubernetes-multinode.md#전환-확인표)
- **실제 서버 시험**. 현재 전용 서버와 이미지에서 기동, 월드 로드, PlayFab 등록, 외부 게임 접속까지 각각 시각을 기록합니다. 동일 공개 포트 시험에는 구분되는 두 공인 IPv4가 필요합니다. 자동 기동 여부를 판정할 때 등록 전 첫 UDP 도착, 재시도 시 연결, 유휴 종료 후 저장 복구를 확인합니다.
