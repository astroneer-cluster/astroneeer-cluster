# 아스트로니어 같은 포트 라우팅과 자동 기동 검토

`mc-router`의 **서버별 자동 기동·정지 정책**은 아스트로니어에도 적용할 수 있습니다. **모든 서버의 공개 포트를 `8777/UDP`로 통일하려면 동시에 운영할 서버마다 구분되는 목적지 IP가 필요합니다.** 같은 공인 IPv4와 같은 UDP 포트에서 도메인 이름만으로 서버를 선택하는 기능은 현재 공개 자료와 런처 소스에서 확인되지 않았습니다. [mc-router 백엔드 선택 코드](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/server/connector.go#L366-L395), [System Era 전용 서버 설정](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

## 같은 게임 포트에서 서버 선택

| 접속 주소 | 동시 운영 판단 |
| --- | --- |
| `main.example.com:8777`과 `second.example.com:8777`이 서로 다른 공인 IPv4로 연결 | 목적지 IP별로 게임을 전달할 수 있습니다. 서버별 `PublicIP`를 각 공인 주소로 지정하고 `Engine.ini`의 `[URL] Port`는 두 서버 모두 `8777`을 사용합니다. |
| 두 도메인이 같은 공인 IPv4와 같은 `8777`로 연결 | 일반 UDP 전달 계층에 두 도메인을 구분할 정보가 없습니다. 아스트로니어가 대상 호스트명을 첫 게임 패킷에 제공한다는 공개 근거도 확인되지 않았습니다. |
| 같은 공인 IPv4의 `8777`과 `8778`로 연결 | 목적지 포트로 서버를 선택할 수 있습니다. 현재 `servers/` 템플릿과 설치 문서의 다중 인스턴스 구성입니다. |

Minecraft Java의 `mc-router`는 TCP 게임 핸드셰이크에서 `ServerAddress`를 읽어 서버를 선택합니다. UDP의 IP 주소와 포트에는 사용자가 입력한 DNS 이름이 들어가지 않습니다. AstroTuxLauncher는 PlayFab의 서버를 `PublicIP:Engine.ini Port`로 조회하고, 기동 시 같은 조합에 등록된 기존 로비에 등록 해제를 요청합니다. 따라서 두 서버가 같은 공인 IP와 포트를 광고하면 패킷 전달뿐 아니라 런처 등록 단계에서도 충돌할 수 있습니다. [UDP 명세](https://datatracker.ietf.org/doc/html/rfc768), [PlayFab 조회 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84-L102), [런처 등록 해제 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L1262-L1293)

호스트에 구분된 수신 IP가 있으면 Docker의 주소 지정 포트 게시로 전달할 수 있습니다. 아래는 서버별 Compose 파일에서 기존 `ports`를 교체하는 예시입니다. 각 서버의 `.env`에 서로 다른 호스트 수신 IP를 지정합니다. NAT 환경에서는 공인 IP별 전달 규칙이 서로 다른 호스트 수신 IP로 이어져야 합니다. 게임에 광고하는 `PublicIP`는 외부에서 접속할 공인 주소를 사용합니다. [Docker 포트 게시](https://docs.docker.com/engine/network/port-publishing/)

```yaml
services:
  astroneer:
    ports:
      - target: 8777
        published: "8777"
        protocol: udp
        host_ip: "${ASTRONEER_BIND_IP:?set the host bind IP}"
```

### `nip.io` 이름과 단일 공개 포트

DNS 조회에서 `factory.192.168.20.37.nip.io`와 `second.192.168.20.37.nip.io`는 모두 `192.168.20.37`을 반환했습니다. 두 주소에 `:8777`을 붙이면 목적지가 동일합니다. HTTPS 관리 서비스 `astro-api`는 요청의 호스트명이나 `/api/{서버명}/…` 경로를 읽을 수 있습니다. 게임 UDP 수신기는 `nip.io`에 요청한 이름을 받지 않으므로, 현재 확인된 아스트로니어 접속 방식에서는 같은 IP와 포트를 사용하는 두 이름을 게임 서버 선택 키로 쓸 수 없습니다. [nip.io DNS 동작](https://nip.io/), [UDP 명세](https://datatracker.ietf.org/doc/html/rfc768), [System Era 서버 접속 주소 안내](https://blog.astroneer.space/p/astroneer-dedicated-server-details/)

클라이언트 접속 포트를 `8777/UDP`로 고정하려면 **서버별 수신 IP**를 배정합니다. K3s에서 MetalLB처럼 서로 다른 수신 IP를 할당하는 로드밸런서를 사용하면 두 `LoadBalancer` 서비스가 같은 라우터 Pod를 선택하면서 서로 다른 수신 포트로 전달할 수 있습니다. 라우터는 자신이 받은 포트로 하위 서버를 선택합니다. 아래 주소와 포트는 설계 예시입니다. `.37`과 `.38`은 DNS 해석만 검증했으며, 배포할 때는 해당 네트워크에서 실제로 사용할 수 있는 두 주소를 예약합니다. [MetalLB 서비스별 IP 할당](https://metallb.io/usage/#requesting-specific-ips), [Kubernetes Service 포트 매핑](https://kubernetes.io/docs/concepts/services-networking/service/#defining-a-service)

| LAN 접속 예시 | 라우터 Pod의 수신 포트 | 하위 게임 서비스 | 게임 Pod 수신 |
| --- | --- | --- | --- |
| `factory.192.168.20.37.nip.io:8777` | `18777/UDP` | `factory-game.astro-servers.svc:8777/UDP` | `8777/UDP` |
| `second.192.168.20.38.nip.io:8777` | `18778/UDP` | `second-game.astro-servers.svc:8778/UDP` | `8777/UDP` |

두 게임 Pod는 `Engine.ini`에서 `8777`을 유지합니다. 내부 포트 `8778`은 `second-game` 서비스의 `port`이며 `targetPort`로 게임 Pod의 `8777`에 연결됩니다. AstroTuxLauncher가 PlayFab 조회에 `PublicIP:Engine.ini Port`를 사용하므로 내부 서비스 포트는 게임이 광고하는 포트로 사용하지 않습니다. 실제 배포에서는 각각의 외부 접속 `IP:8777`이 PlayFab에 등록되는지 확인합니다. 사설 IP에서 DNS 조회가 성공했다는 결과는 공식 클라이언트가 DNS 이름을 입력받고 해당 서버에 입장한다는 확인과는 별개입니다. [AstroTuxLauncher 등록 흐름](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L762-L846)

루프백 모의 시험에서는 서로 다른 IP의 같은 UDP 포트를 받아 서로 다른 라우터 수신 포트와 두 백엔드에 순서대로 전달했습니다. 양쪽 클라이언트가 각각 올바른 백엔드의 응답을 원래 접속한 IP와 포트에서 받았습니다.

## 자동 기동과 복구 규칙

`mc-router`는 Docker 상태를 보고 정지된 컨테이너를 시작한 뒤 TCP 연결을 반복해 백엔드가 열릴 때까지 기다립니다. 서버별 설정으로 유휴 종료도 지정할 수 있습니다. 아스트로니어 구성에서는 호스트 관리 서비스가 Compose 프로젝트를 기동하고, 준비 상태는 서버별 Rust 체커가 확인합니다. [mc-router Docker 기동·정지 코드](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/server/docker.go#L102-L193), [Compose 시작 순서](https://docs.docker.com/compose/how-tos/startup-order/)

```mermaid
flowchart LR
    Player["아스트로니어 클라이언트"]
    Admin["관리 화면 또는 시작 API"]
    Supervisor["호스트 관리 서비스<br/>등록된 Compose 프로젝트 기동"]
    A["main 게임 + checker"]
    B["second 게임 + checker"]

    Player -->|"공인 IP A · 8777/UDP"| A
    Player -->|"공인 IP B · 8777/UDP"| B
    Admin -->|"인증된 서버 시작 요청"| Supervisor
    Supervisor -->|"Compose 시작 · 정지"| A
    Supervisor -->|"Compose 시작 · 정지"| B
    A -->|"checker.sock · UDP 바인딩과 RCON 응답"| Supervisor
    B -->|"checker.sock · UDP 바인딩과 RCON 응답"| Supervisor
```

호스트 관리 서비스는 게임 컨테이너가 모두 내려가도 실행합니다. 등록된 서버 ID를 고정된 경로와 Compose 프로젝트에 연결하고, 서버마다 실행 중인 기동 작업을 하나로 합칩니다. 체커 자체에는 Docker 제어 권한이 필요 없습니다. 시작 요청은 우선 인증된 관리 API 또는 상시 실행 정책에서 받습니다.

| 관측한 상태 | 관리 서비스의 동작 |
| --- | --- |
| 의도적으로 정지 또는 점검 모드 | 정지 상태를 유지합니다. 명시적 시작 요청이 들어오면 점검 정책을 확인합니다. |
| 실행이 필요한 서버가 정지됨 | 등록된 프로젝트에서 `astroneer`와 `checker`를 함께 기동하고 `starting`으로 표시합니다. 같은 서버에 중복 요청이 와도 진행 중인 작업을 반환합니다. |
| Docker가 이미 `restarting` | Docker의 복구를 기다립니다. 관리 서비스에서 같은 컨테이너에 재시작을 중복 요청하지 않습니다. |
| 컨테이너는 시작됐고 체커가 준비 중 | Steam 설치·업데이트, Wine 기동, 첫 월드 로드를 포함한 부팅 기한을 적용합니다. 기한 안에는 다시 기동하지 않습니다. |
| 체커 소켓에 연결할 수 없거나 검사 시각이 오래됨 | Docker에서 게임과 체커 상태를 각각 조회합니다. 게임이 실행 중이면 체커 연결을 우선 복구합니다. 게임이 내려가 있고 정책상 실행이 필요하면 두 서비스를 기동합니다. |
| 체커가 연속 실패 후 `degraded`를 보고함 | Docker가 실행 중인 경우에도 장애로 표시합니다. 자동 재시작을 허용한 서버에 한해 기동 유예, 실패 원인, 최근 복구 시도를 확인한 뒤 간격과 횟수를 제한해 재시작합니다. 외부 접속 실패만 관측되면 포트 전달과 등록 상태를 확인합니다. |
| 최신 체커 검사가 성공함 | 로컬에서 준비된 상태로 표시합니다. PlayFab 등록과 외부 클라이언트의 월드 진입은 별도로 확인합니다. |

체커의 `/readyz`는 연속 실패 한두 번 동안 이전의 `ready`를 유지합니다. 기동 완료 판정에는 `/status`의 기동 이후 `local.checked_at`, `local.state=ready`, `local.udp_bound=true`, `local.rcon_responded=true`를 함께 사용합니다. 첫 정상 응답에서 `world.name`이 아직 비어 있으면 월드가 로드될 때까지 기다립니다. 관리 명령에서 대기열이나 최근 상태 변경이 검사를 늦출 수 있으므로 오래된 스냅샷을 성공 근거로 쓰지 않습니다. [현재 체커 상태 판정](../../astro-checker/src/monitor.rs), [Docker 재시작 정책](https://docs.docker.com/engine/containers/start-containers-automatically/)

## 접속 시 기동과 유휴 종료

- **게임 접속으로 기동**. 꺼진 서버의 등록 정보만으로 게임 클라이언트가 첫 UDP 패킷을 보내는지 실제 Steam 클라이언트에서 확인해야 합니다. 런처는 게임 프로세스를 시작한 뒤 새 PlayFab 등록을 기다립니다. 등록이 없을 때 클라이언트가 패킷을 보내지 않으면 UDP 수신기를 배치해도 기동 요청을 받지 못합니다. [런처의 서버 등록 흐름](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L767-L846)
- **UDP 라우터가 기동 요청을 받는 구성**. 첫 패킷이 도착하는 조건을 확인하면 라우터가 공개 `IP:포트`를 계속 소유하고, 게임은 내부 엔드포인트에서 수신하도록 구성할 수 있습니다. 같은 호스트 주소를 게임 컨테이너도 게시하면 바인딩이 충돌합니다. 라우터는 대상 서버별로 기동 요청을 합치고 발신원 및 서버별 요청 빈도를 제한합니다. 백엔드 준비 전에는 데이터그램을 적재하지 않고 클라이언트의 재시도를 기다리는 방식부터 시험합니다. 서로 다른 공개 엔드포인트에서 송신·응답 주소, 런처의 UDP 검사, PlayFab 등록을 확인해야 합니다. Minecraft의 대기 메시지와 로그인 유지 기능은 Java 프로토콜을 사용합니다. [mc-router의 기동 대기 동작](https://github.com/itzg/mc-router/blob/6db9de729ce9db0da2cfb5676f6bfedaf938964c/README.md#docker-auto-scale-updown), [AstroTuxLauncher 시작 전 네트워크 검사](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L461-L499)
- **유휴 종료**. 기본값은 꺼두고, 활성화한 서버에 한해 체커의 최신 `GET /players`가 연속으로 빈 배열일 때 유휴 시간을 셉니다. 조회 실패와 새 기동 요청은 유휴 타이머를 초기화합니다. 종료 직전에 접속자와 관리 명령 진행 여부를 다시 확인합니다. 마지막 조회와 종료 사이에 새 접속이 들어오는 경우를 제어하려면 라우터에서 접속 유입을 일시 중지할 수 있어야 합니다. 운영 반영 전 Compose의 정상 종료에서 저장 파일 갱신과 재기동 후 월드 복구를 확인합니다. RCON `shutdown_server`의 성공은 RCON이 닫혔음을 뜻하므로, 컨테이너의 의도적인 정지는 Compose에서 관리합니다. [체커 관리 API](rcon-reference.md#체커-rcon-api)

## 검증 결과와 남은 시험

| 점검 항목 | 결과 |
| --- | --- |
| 서로 다른 IP의 동일 UDP 포트 | Docker에서 두 루프백 IP의 같은 호스트 UDP 포트를 각각 다른 모의 게임 컨테이너의 `8777/UDP`에 게시했습니다. 두 주소가 각기 다른 서버 응답을 반환했고, 응답 출발지도 클라이언트가 사용한 주소와 일치했습니다. |
| 게임이 실행 중인 상태에서 RCON만 중단 | 모의 게임과 현재 Rust 체커를 Compose로 실행했습니다. 첫 실패에서 `rcon_responded=false`와 `/readyz 200`이 함께 관측됐고, 세 번째 실패에서 `degraded`와 `503`이 관측됐습니다. 그동안 게임 컨테이너는 계속 실행 중이었습니다. |
| 서버와 체커 동시 정지·재기동 | 두 서비스가 정지되면 체커 HTTP에 연결할 수 없었고, Compose에서 둘을 다시 기동한 뒤 정상 검사 결과를 받았습니다. |
| 두 공인 IP의 실제 접속 및 라우터를 통한 기동 | 두 게임을 `8777/UDP`로 PlayFab에 각각 등록하고 외부 Steam 클라이언트가 올바른 월드에 입장하는 시험이 남아 있습니다. 등록 전 첫 UDP 패킷이 도착하는지와 기동 후 재시도 동작도 여기서 확인합니다. |

첫 구현 범위는 호스트 관리 서비스의 **정지 서버 시작, 상시 실행 서버 복구, 체커 기반 준비 판정**입니다. 공개 포트는 지금처럼 `8777/8778`로 운영하거나 공인 IP가 두 개면 `8777/8777`을 적용할 수 있습니다. 클라이언트 패킷을 계기로 기동하는 UDP 라우터와 유휴 종료는 실제 접속 검증 후 추가할 항목입니다.

Rust 모듈, 관리 API, 구현 순서와 완료 기준은 [astro-router 개발 계획](astro-router-development-plan.md)에 정리했습니다.
