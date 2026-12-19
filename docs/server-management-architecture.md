# 아스트로니어 관리 웹 설계

서버별 `checker` 컨테이너에 Rust 웹 서버를 함께 띄우고, 브라우저에서는 하나의 관리 URL로 접속합니다. **조회와 제어는 HTTP JSON API, 상태와 작업 결과는 SSE(Server-Sent Events)**를 사용합니다. 웹 서버는 `axum`, 게임 상태 수집과 명령 실행은 같은 프로세스의 `tokio` 작업으로 구성합니다. [Axum SSE](https://docs.rs/axum/latest/axum/response/sse/), [브라우저 EventSource](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events)

정지된 서버의 자동 기동, 체커 기반 준비 판정과 같은 UDP 포트의 게임 라우팅은 [라우팅과 자동 기동 검토](server-routing-and-lifecycle.md)에 정리했습니다.

## 배치 구조

```mermaid
flowchart LR
    Browser["관리 브라우저"] <-->|"HTTPS · JSON API · SSE"| Gateway["관리 게이트웨이 · Caddy<br/>인증 · UI 제공 · 서버별 라우팅"]
    Player["게임 클라이언트"]

    subgraph Main["servers/astroneer-main"]
        Checker1["Rust checker + Axum"]
        Astro1["Astroneer"]
        Checker1 -->|"공유 루프백 · RCON 1234/TCP"| Astro1
    end

    subgraph Second["servers/astroneer-second"]
        Checker2["Rust checker + Axum"]
        Astro2["Astroneer"]
        Checker2 -->|"공유 루프백 · RCON 1234/TCP"| Astro2
    end

    Gateway <-->|"HTTP · Unix 소켓 main"| Checker1
    Gateway <-->|"HTTP · Unix 소켓 second"| Checker2
    Player -->|"8777/UDP"| Astro1
    Player -->|"8778/UDP"| Astro2
```

- **게임 서버와 체커**. 각 인스턴스의 `checker`는 기존 [네트워크 설계](server-healthcheck.md#rust-체커-배치-구조)대로 `network_mode: "service:astroneer"`를 사용합니다. RCON은 공유 루프백에서 접근합니다. 체커는 자기 서버의 INI 디렉터리를 읽기 전용으로 마운트합니다. [Docker Compose 네트워크 모드](https://docs.docker.com/compose/how-tos/networking/#change-the-network-mode)
- **체커 웹 서버**. Axum은 TCP 관리 포트를 열지 않고 Unix 도메인 소켓에서 HTTP를 받습니다. 예를 들어 호스트의 `servers/astroneer-main/run/checker.sock`을 해당 체커가 만들고, 게이트웨이는 그 `run` 디렉터리만 읽기 전용으로 마운트합니다. 체커와 게이트웨이가 필요한 소켓에만 접근할 수 있도록 디렉터리와 소켓 권한을 설정합니다. Docker 헬스체크도 같은 소켓의 `/readyz`를 사용합니다. 소켓이 들어 있는 디렉터리를 마운트하면 체커 재시작 때 만들어진 새 소켓에 연결할 수 있습니다. [Axum UnixListener 지원](https://docs.rs/axum/latest/axum/serve/trait.Listener.html), [Caddy Unix 소켓 업스트림](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#upstream-addresses)
- **공용 게이트웨이**. Caddy가 한 HTTPS 주소에서 관리자 UI를 제공하고 인증을 처리합니다. `/api/v1/servers/astroneer-main/`과 `/api/v1/servers/astroneer-second/`를 운영자가 등록한 각 소켓으로 전달합니다. 서버 목록도 이 등록 정보를 기준으로 표시해 한 체커가 중단돼도 다른 서버는 관리할 수 있습니다. 브라우저 요청에서 받은 서버 ID로 파일 경로를 조합하지 않고 등록된 경로만 사용합니다. [Caddy 인증 연동](https://caddyserver.com/docs/caddyfile/directives/forward_auth)

## 프로토콜 선택

| 방식 | 이 설계에서 맡는 역할 |
| --- | --- |
| **HTTP JSON + SSE** | 조회와 관리 명령은 일반 HTTP 요청으로 받고, 상태와 작업 결과는 브라우저의 `EventSource`에 전달합니다. 브라우저가 연결을 다시 시도할 수 있고 명령별 HTTP 결과도 남길 수 있어 첫 버전에 적합합니다. |
| **WebSocket** | 브라우저가 입력을 지속적으로 보내야 하는 양방향 기능에 검토합니다. 저장·추방·허용 목록 변경은 각각 독립된 HTTP 요청으로 처리합니다. |
| **gRPC** | 웹 이외의 애플리케이션이 타입이 정의된 RPC를 사용해야 할 때 검토합니다. 브라우저용 gRPC-Web은 변환 계층이 필요하며 공식 클라이언트에서 서버 스트리밍에 `grpcwebtext` 모드를 사용합니다. |

[MDN SSE 연결과 재접속](https://developer.mozilla.org/en-US/docs/Web/API/Server-sent_events/Using_server-sent_events), [Caddy WebSocket·SSE 프록시](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#streaming), [gRPC-Web 스트리밍 지원](https://github.com/grpc/grpc-web#streaming-support)

## 구현 단위와 배포 계약

| 구성 요소 | 책임 |
| --- | --- |
| `checker`의 `config` | `Engine.ini`에서 게임 UDP 포트를, `AstroServerSettings.ini`에서 RCON 포트와 비밀번호를 읽습니다. 설정 파일이 생성 또는 교체되는 동안에는 `starting` 상태와 원인 코드를 제공합니다. |
| `checker`의 `rcon` | 로컬 TCP 연결, 인증, 읽기 제한 시간과 응답 파싱을 담당합니다. 읽기와 쓰기는 한 실행 작업이 순서대로 처리합니다. |
| `checker`의 `monitor` | UDP 소켓과 RCON 응답을 주기적으로 확인하고 최신 상태를 보관합니다. 접속자 목록은 `DSListPlayers`, 저장 목록은 `DSListGames`에서 읽습니다. |
| `checker`의 `operations` | 서버별 SQLite에서 관리 명령의 접수, 실행 상태, 중복 요청, 감사 기록을 관리합니다. |
| `checker`의 `http` | Axum의 조회·작업 API와 SSE를 Unix 소켓에 제공합니다. Docker용 `/readyz`도 같은 소켓에서 제공합니다. |
| `admin`의 Caddy와 웹 UI | 로그인 세션 확인, 접근 제어, 서버 목록과 UI 제공, 등록된 소켓으로 API 요청 전달을 맡습니다. |

같은 `checker` 이미지를 모든 인스턴스에 사용합니다. 서버 추가 시 기존 [서버 템플릿](../../servers/_template/compose.yml)과 인스턴스별 포트 설정을 사용하고, 관리 목록에도 같은 서버 ID를 등록합니다. 아래의 파일 배치는 구현 시 사용할 기준입니다.

```text
astro-checker/                       Rust 소스와 Dockerfile
admin/                               Caddy 설정과 관리 UI
  servers.toml                       서버 ID, 표시 이름, 정해진 소켓 경로
servers/astroneer-main/
  compose.yml                        astroneer
  compose.checker.yml                checker
  saved/Config/WindowsServer/        게임 INI → checker 읽기 전용
  run/checker.sock                   checker HTTP 소켓 → Caddy
  checker-data/operations.sqlite3    명령 이력 → checker 전용
servers/astroneer-second/            같은 구조, 별도 8778/UDP
```

관리 목록과 Caddy 경로는 같은 `servers.toml`에서 배포 시 생성합니다. 새 항목의 Compose 프로젝트 이름, 소켓 경로와 외부 게임 포트가 기존 항목과 겹치지 않는지 확인한 뒤 게이트웨이 설정을 반영합니다. 첫 버전의 `viewer`와 `operator`는 두 역할 모두 등록된 서버를 조회할 수 있고 `operator`만 조작할 수 있습니다. Caddy는 등록된 서버의 공개 API 경로만 전달하고 서버별 접두어를 제거합니다. 예를 들어 `/api/v1/servers/astroneer-main/status`가 `main`의 소켓에 있는 `/status`로 전달됩니다. Docker의 `/readyz`와 SQLite에는 게이트웨이 경로를 두지 않습니다. [Caddy 경로 재작성](https://caddyserver.com/docs/caddyfile/directives/reverse_proxy#rewrites)

## 웹 API와 명령 처리

| 브라우저 경로 | 메서드 | 동작 |
| --- | --- | --- |
| `/api/v1/servers` | `GET` | 현재 사용자가 관리 화면에서 볼 수 있는 등록 서버 목록을 반환합니다. |
| `/api/v1/servers/{id}/status` | `GET` | 체커가 마지막으로 확인한 로컬 준비 상태, 게임 빌드, 활성 월드, 접속자 수, 검사 시각을 반환합니다. 외부 접속 시험 결과는 별도 필드입니다. |
| `/api/v1/servers/{id}/players` | `GET` | 현재 접속자와 관리에 필요한 플레이어 식별자를 반환합니다. |
| `/api/v1/servers/{id}/saves` | `GET` | 저장 목록과 활성 월드를 반환합니다. |
| `/api/v1/servers/{id}/rcon/statistics` | `GET` | 게임 서버가 보고하는 통계를 반환합니다. |
| `/api/v1/servers/{id}/rcon/players` | `GET` | 접속 이력과 이름으로 분류한 플레이어까지 조회합니다. |
| `/api/v1/servers/{id}/rcon/commands` | `GET` | 체커가 제공하는 RCON 조회와 관리 명령을 반환합니다. |
| `/api/v1/servers/{id}/events` | `GET` | SSE로 최신 상태, 플레이어 접속 변화, 작업 결과를 전달합니다. |
| `/api/v1/servers/{id}/actions` | `POST` | 저장, 플레이어 추방, 허용 목록 변경 등 정의한 명령을 작업으로 접수합니다. 응답은 `202 Accepted`와 작업 ID입니다. |
| `/api/v1/servers/{id}/operations/{operation_id}` | `GET` | 작업의 최신 결과와 검사 시각을 반환합니다. SSE 연결이 끊겼을 때도 작업 결과를 조회할 수 있습니다. |

### 상태 모델

| 필드 | 값 | 판정 |
| --- | --- | --- |
| `local.state` | `starting`, `ready`, `degraded` | 초기 설정 생성과 서버 기동 중에는 `starting`입니다. 최근 검사에서 UDP 바인딩과 RCON 통계가 모두 확인되면 `ready`입니다. 준비 기한을 넘기거나 연속 검사에 실패하면 `degraded`로 바뀝니다. |
| `external.state` | `unknown`, `passed`, `failed` | 외부 네트워크의 클라이언트 검사 결과를 사용합니다. 아직 실행하지 않았거나 마지막 검사 결과가 오래되면 `unknown`입니다. |
| UI 연결 상태 | `connected`, `checker_unreachable` | 게이트웨이가 체커에서 응답을 받지 못하면 UI는 마지막 정상 응답에 시각을 표시하고 `checker_unreachable`로 표시합니다. |

`GET /status`는 체크 결과를 반환하므로 기동 중이나 서버가 응답하지 않는 경우에도 체커 자체가 살아 있으면 HTTP `200`을 반환합니다. Docker의 `/readyz`는 `local.state`가 `ready`일 때 `200`, 그 외에는 `503`입니다. 관리 화면은 `local`, `external`, 체커 연결을 각각 표시합니다. 첫 설정값으로 정상 상태 검사 간격은 10초, 상태 악화 판정은 연속 실패 3회로 두고, 첫 Steam 설치와 월드 로드 시간은 배포 환경에서 측정해 기동 유예 시간을 정합니다.

```json
{
  "server_id": "astroneer-main",
  "local": {
    "state": "ready",
    "checked_at": "2026-12-19T05:30:00Z",
    "udp_bound": true,
    "rcon_responded": true
  },
  "external": {"state": "unknown", "checked_at": null},
  "build": "1.0.0.0",
  "world": {"name": "SAVE_1", "online_players": 0, "max_players": 8}
}
```

### 상태 스트리밍

서버 목록은 상태 조회 API로 갱신하고, 서버 상세 화면은 해당 인스턴스의 `EventSource` 하나를 엽니다. SSE는 연결 직후 `snapshot`을 보내고 `status.updated`, `players.changed`, `saves.changed`, `operation.updated`를 이어서 전달합니다. 목록 변경 이벤트를 받으면 해당 조회 API를 다시 호출합니다. 접속자 수는 `DSListPlayers` 응답의 `inGame`으로 계산합니다. [AstroTuxLauncher 접속자 집계](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L525)

체커는 구독 시점의 스냅샷을 읽고 검사 결과와 작업 상태가 바뀌면 이벤트를 보냅니다. 짧은 시간에 여러 상태가 바뀌거나 스트림이 밀리면 최신 값만 전달될 수 있습니다. 재연결 시 조회 API로 목록과 화면에 남은 작업 ID를 갱신합니다. 체커는 15초마다 연결 유지 댓글을 보냅니다. 세션 만료에 따른 스트림 종료는 게이트웨이에서 처리할 항목입니다. [HTML SSE 표준](https://html.spec.whatwg.org/multipage/server-sent-events.html), [Tokio watch 채널](https://docs.rs/tokio/latest/tokio/sync/watch/)

```text
event: operation.updated
data: {"server_id":"astroneer-main","operation_id":"25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a","state":"sent","updated_at":"2026-12-19T05:30:02Z"}

```

### 관리 명령과 상태 전이

`POST /actions`의 본문은 명령별 JSON 객체입니다. 저장, 새 월드 생성, 불러오기, 추방, 플레이어 분류 변경, 허용 목록 적용, 서버 종료를 작업으로 접수합니다. 소켓 소유자나 루트로 확인되지 않은 호출자에게는 `403`, 본문이나 인자가 잘못되면 `400`, 게임이 준비되지 않았거나 작업 대기열이 가득 차면 `503`을 반환합니다. 첫 응답에는 작업 ID와 상대 조회 URL이 들어갑니다. [RCON API 명령표](rcon-reference.md#체커-rcon-api), [HTTP 상태 코드](https://www.rfc-editor.org/rfc/rfc9110.html#name-status-codes)

```http
POST /api/v1/servers/astroneer-main/actions
Content-Type: application/json
Idempotency-Key: 0f4f77cb-ec09-4257-b2e4-b5f3ba837a82

{"type":"save_world"}
```

```json
{
  "operation_id": "25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a",
  "state": "queued",
  "status_url": "operations/25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a"
}
```

SQLite의 `operations` 테이블을 인스턴스별 작업 큐로 사용합니다. 서버당 대기 한도는 16건, 대기 기한은 60초입니다. 인증과 인자 검증을 마친 뒤 `서버 ID + 호출자 UID + Idempotency-Key`를 하나의 트랜잭션에서 확인합니다. 기존 키를 먼저 확인하고 새 작업에만 준비 상태와 큐 용량 검사를 적용합니다. 같은 요청의 재전송에는 기존 작업과 HTTP `200`을 반환하며, 키가 같고 요청 내용이 달라지면 `409`입니다. 새 작업은 호출자, 검증된 인자, 접수 시각과 함께 `queued`로 커밋한 후 HTTP `202`를 반환합니다. 실행 작업은 발송 전에 `dispatching`을 커밋하고 RCON 연결과 명령 대상을 확인합니다. 상태 수집과 명령 전송은 하나의 실행 작업에서 직렬로 처리합니다. [SQLite 트랜잭션 커밋](https://www.sqlite.org/atomiccommit.html)

```mermaid
stateDiagram-v2
    [*] --> queued
    queued --> dispatching: 작업 실행 권한을 얻음
    queued --> cancelled: 대기 시간이 지났거나 체커가 재시작함
    dispatching --> sent: RCON으로 전송함
    dispatching --> failed: 연결 또는 대상 확인 실패
    dispatching --> succeeded: 요청한 상태가 이미 적용됨
    dispatching --> unknown: 실행 여부를 확인할 수 없음
    sent --> succeeded: 후속 조회로 결과를 확인함
    sent --> failed: 서버가 명시적으로 거부함
    sent --> unknown: 확인 기한이 지났거나 체커가 재시작함
```

게임 명령과 SQLite 갱신은 하나의 원자적 작업으로 묶을 수 없습니다. 전송 중에 연결이 끊기거나 체커가 종료되면 이전의 `dispatching`과 `sent`를 `unknown`으로 정리하고 재전송하지 않습니다. `queued`는 체커 재시작 때 `cancelled`로 정리합니다. `DSSaveGame`은 저장 완료 응답을 기다리지 않으므로 `sent`를 완료로 표시하지 않습니다. 후속 저장 정보만으로 수동 저장과 자동 저장을 구분할 수 없다면 결과는 `unknown`입니다. [AstroTuxLauncher 저장 명령](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L260)

## 권한과 운영 범위

- 현재 체커는 Linux Unix 소켓에 연결한 프로세스의 UID로 조작 권한을 확인합니다. HTTPS 게이트웨이 도입 시에는 게이트웨이에서 사용자 역할을 검증하고 조작 요청을 권한이 있는 로컬 연결로 전달해야 합니다. 쿠키 세션을 쓰면 상태 변경 요청에 CSRF 검증을 적용합니다. [Caddy 인증 헤더 전달](https://caddyserver.com/docs/caddyfile/directives/forward_auth), [OWASP CSRF 방어 지침](https://cheatsheetseries.owasp.org/cheatsheets/Cross-Site_Request_Forgery_Prevention_Cheat_Sheet.html)
- 브라우저에는 자연어 콘솔 입력 대신 유형이 정해진 명령과 검증된 인자만 제공합니다. RCON 비밀번호는 체커 안에서 읽고, API 응답에는 담지 않습니다. 관리 요청에는 운영자, 대상 서버, 작업 ID, 결과를 기록합니다. [AstroTuxLauncher RCON 명령 목록](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L177)
- 게임 내 관리는 체커가 맡습니다. Docker 컨테이너의 시작·정지·재시작은 첫 배포에서 호스트의 Compose 운영 명령으로 처리합니다. 체커는 게임 서버의 네트워크에 의존하므로 게임이 정지된 상태에서도 웹에서 컨테이너를 시작해야 한다면, Compose 프로젝트별로 권한을 제한한 호스트 관리 서비스가 별도로 필요합니다. 체커에는 Docker 소켓을 마운트하지 않습니다. [Compose 서비스 시작 순서](https://docs.docker.com/compose/how-tos/startup-order/)

## 구현 순서와 검증 기준

1. **실제 RCON 조회 검증**. 대상 이미지로 한 서버를 실행하고, 기존 AstroTuxLauncher가 연결된 상태에서 체커의 `DSServerStatistics`·`DSListPlayers`·`DSListGames` 조회가 동시에 동작하는지 확인합니다. 이 확인을 먼저 마친 뒤 명령 전송을 붙입니다.
2. **서버별 상태 표시**. `8777/UDP`와 `8778/UDP`를 사용하는 두 프로젝트를 같은 이미지로 실행하고, 한 게임이 정지되거나 한 체커만 사라졌을 때 해당 서버의 로컬 상태 또는 연결 상태만 바뀌는지 확인합니다.
3. **작업과 권한**. 같은 키로 동시에 요청해도 하나의 작업만 접수되는지 확인합니다. 키가 같고 본문이 다르면 `409`, 읽기 전용 계정으로 실행하면 `403`이어야 합니다. 전송 직후 체커를 종료해도 재기동 후 같은 작업을 다시 실행하지 않는지 확인합니다.
4. **스트림 복구**. SSE를 끊었다 다시 연결했을 때 최신 상태로 복구되고, 연결이 끊긴 동안 접수된 명령의 결과도 작업 조회로 확인할 수 있어야 합니다. 한 서버의 연결 실패가 다른 서버의 스트림과 조작에 영향을 주지 않는지 확인합니다.

[Rust 체커의 조회 및 관리 명령 API](rcon-reference.md#체커-rcon-api)는 SQLite 작업 큐와 SSE를 포함합니다. 브라우저 관리 화면과 HTTPS 인증 게이트웨이는 설계 단계입니다.
