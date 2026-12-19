# 아스트로니어 전용 서버 헬스체크 조사

2026년 12월 19일 기준, **실행 중인 아스트로니어 전용 서버에 UDP로 질의해 상태·버전·접속자 수를 가져오는 공개 명세는 확인되지 않았습니다.** 공식 문서는 게임 접속용 UDP 포트를 설명합니다. 공개 런처 소스에서 확인한 상태 조회는 PlayFab의 HTTPS 등록 조회와 서버 내부 TCP 관리 콘솔을 사용합니다. 이 프로젝트의 첫 번째 서버는 `8777/UDP`, 두 번째 서버 예시는 `8778/UDP`입니다. [System Era 전용 서버 안내](https://astroneer.space/dedicatedserver/), [런처 PlayFab 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84), [런처 RCON 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L20), [설치 가이드](dedicated-server.md)

## Rust 체커 실행

서버 디렉터리마다 [선택용 Compose 파일](../../servers/_template/compose.checker.yml)을 사용합니다. 이전에 만든 인스턴스에는 템플릿에서 이 파일을 복사합니다. 작업 디렉터리는 저장소의 `servers/<서버이름>`입니다.

```bash
mkdir -p -m 0700 run checker-data
export CHECKER_UID="$(id -u)" CHECKER_GID="$(id -g)"
docker compose -f compose.yml -f compose.checker.yml up -d --build
docker compose -f compose.yml -f compose.checker.yml ps
```

체커는 게임 컨테이너의 루프백으로 RCON에 연결합니다. 체커 사용자에 해당 디렉터리의 INI 읽기 권한과 `run`, `checker-data`의 쓰기 권한이 필요합니다. `checker-data/operations.sqlite3`에는 관리 명령의 접수 기록과 결과가 저장됩니다. 두 서비스를 함께 운영할 때 `logs`, `stop`, `up` 명령에 두 Compose 파일을 동일하게 전달합니다. `CHECKER_STARTUP_GRACE_SECS`의 기본값은 300초입니다.

게임이 시작 시 INI를 재작성하면서 `ConsolePort`를 제거할 수 있습니다. 이 경우 체커는 기본 `1234/TCP`를 사용합니다. 게임 서버가 사용자 지정 RCON 포트로 수신하도록 구성했다면 체커에도 `CHECKER_RCON_PORT`로 같은 값을 지정합니다.

```bash
curl --unix-socket run/checker.sock http://localhost/status
curl --unix-socket run/checker.sock http://localhost/players
curl --unix-socket run/checker.sock http://localhost/saves
curl --unix-socket run/checker.sock http://localhost/readyz
curl -N --unix-socket run/checker.sock http://localhost/events
```

체커는 `/status`에서 로컬 준비 상태와 외부 접속 결과를 따로 표시합니다. `/readyz`는 로컬 `ready`일 때 HTTP `200`을 반환합니다. `/players`, `/saves`는 해당 조회의 유효한 응답이 없을 때 `503`을 반환합니다. `/events`는 첫 `snapshot`과 이후 상태, 목록 및 작업 변경 이벤트를 전달합니다. 전체 통계와 플레이어 이력은 `/rcon/statistics`, `/rcon/players`에서 조회합니다. 관리 명령 요청 본문과 작업 결과 조회 방법은 [RCON API](rcon-reference.md#체커-rcon-api)에 정리했습니다.

외부 포트를 게시하지 않은 실제 전용 서버 `1.47.12.0`에서 체커의 UDP 바인딩 확인, RCON 조회, Unix 소켓 API와 SSE를 검증했습니다. INI를 읽기 시작한 뒤 `starting`에서 `ready`로 바뀌고, 체커의 시험용 INI를 제거하면 연속 세 번 실패한 뒤 `degraded`가 되는 것도 확인했습니다.

## 공개 자료에서 확인한 통신

| 경로 | 확인할 수 있는 상태 | 확인 근거 |
| --- | --- | --- |
| 게임 포트 `8777/UDP` 또는 서버별 `Engine.ini`의 `[URL] Port` | 같은 빌드의 실제 클라이언트가 접속하고 월드에 들어갈 수 있는지 | 공식 안내는 포트와 방화벽 설정을 설명합니다. 상태 질의용 요청·응답 규격은 공개 안내에서 확인되지 않았습니다. [System Era 전용 서버 안내](https://astroneer.space/dedicatedserver/), [게임의 서버 접속 절차](https://nodecraft.com/support/games/astroneer/how-to-join-your-astroneer-server) |
| Valve `A2S_INFO` | 해당 프로토콜을 구현한 게임의 서버 정보 | Steamworks는 게임 포트와 조회 포트를 별도로 정의합니다. Astroneer의 Steam 앱 배포만으로 A2S 지원을 판단할 수 없고, 공식 전용 서버 문서와 조사한 GameDig 지원 목록에서 구현 근거를 찾지 못했습니다. [Steamworks 서버 API](https://partner.steamgames.com/doc/api/ISteamGameServer#InitGameServer), [GameDig 지원 목록](https://github.com/gamedig/node-gamedig/blob/master/GAMES_LIST.md) |
| AstroTuxLauncher `CheckNetwork` | 게임 서버를 시작하기 전 UDP 경로와 포트 포워딩 | 런처가 게임 포트에 임시 수신기를 열고 로컬·외부 테스트를 수행합니다. [런처 시작 순서](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L461), [네트워크 검사 구현](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/net.py#L180) |
| PlayFab `Client/GetCurrentGames` | 공인 IP와 게임 포트에 해당하는 서버 등록·로비 정보 | 런처가 인증된 HTTPS 요청으로 `gameId`를 조회합니다. [런처의 등록 조회](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/playfab.py#L84) |
| Astro RCON `DSServerStatistics` | 전용 서버 프로세스의 현재 관리 명령 응답과 월드 정보 | 컨테이너 내부 `127.0.0.1:1234/TCP`가 기본입니다. 응답에 `build`, `serverName`, `saveGameName`, `maxInGamePlayers` 등의 필드가 정의되어 있습니다. [통계 명령](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L227), [통계 구조](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L326) |

Unreal Engine은 게임 연결을 위한 자체 핸드셰이크를 제공합니다. Epic의 일반 엔진 문서로 Astroneer 빌드의 공개 상태 조회 호환성을 판단할 수 없으므로, 게임 포트의 종단 간 확인에는 현재 빌드의 공식 클라이언트를 사용하는 것이 적합합니다. [Epic 연결 처리 문서](https://dev.epicgames.com/documentation/unreal-engine/API/Runtime/Engine/PacketHandlers/StatelessConnectHandlerComponent?application_version=5.5)

## AstroTuxLauncher의 UDP 검사 동작

1. 서버 프로세스를 실행하기 전에 게임 포트가 비어 있는지 검사합니다.
2. 로컬 검사는 컨테이너에서 `PublicIP:Port`로 임의 값을 보내고, 임시 UDP 소켓에서 같은 값을 받는지 확인합니다. 공유기가 NAT 루프백을 지원하지 않으면 같은 네트워크의 검사만 실패할 수 있습니다.
3. 외부 검사는 같은 게임 포트에 또 다른 임시 UDP 수신기를 열고 커뮤니티 서비스의 `/api/check`를 HTTPS로 호출합니다. 런처의 임시 수신기가 서비스의 예상 UDP 메시지를 받으면 응답합니다. 런처는 서비스 응답의 `server.network` 값을 읽습니다.
4. 네트워크 검사 이후 전용 서버를 시작합니다. 이후 로그의 `Dedicated Server ready!`는 PlayFab에 새 로비가 등록된 시점을 의미합니다. [런처 시작 순서](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L478), [로컬·외부 UDP 소켓 구현](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/net.py#L180), [PlayFab 등록 완료 판정](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L798)

임시 수신기의 응답은 **설치 시점의 UDP 경로 검사**에 활용할 수 있습니다. 실행 중인 게임 서버의 정기 검사에는 별도 응답 근거가 필요합니다. 커뮤니티 [Astroneer Server Checker](https://astroservercheck.joejoetv.de/)는 운영자의 수동 교차 확인에 쓸 수 있습니다. 조사에서는 대상 주소를 보내지 않은 `/api/check` 요청이 HTTP `400`을 반환하는 것까지 확인했습니다. 정상 응답 스키마와 서비스의 `server.network` 판정 기준은 독립적으로 검증되지 않았습니다.

PlayFab 조회는 목록에 등록되어 있는지 보여 줍니다. 목록에 보이는 동안에도 공유기에서 UDP가 차단될 수 있습니다. Microsoft의 2023년 SDK 릴리스 노트에는 `Client/GetCurrentGames`가 레거시 호출 제거 목록에 들어 있으므로, 런처의 호출 사례를 현재 신규 연동의 지원 계약으로 취급하기 어렵습니다. 첫 버전에서는 런처가 이미 남기는 등록 완료 로그를 기동 시점 확인에 사용하고, 주기적인 상태 체크는 로컬 RCON에 맡기는 편이 단순합니다. [런처 등록 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L798), [Microsoft PlayFab SDK 2023 릴리스 노트](https://learn.microsoft.com/en-us/xbox/playfab/release-notes/2023#230320)

## 체커 구현안

### Rust 체커 배치 구조

각 `servers/<서버이름>` Compose 프로젝트에 게임 서버 `astroneer`와 Rust 체커 `checker`를 하나씩 둡니다. 체커에 `network_mode: "service:astroneer"`를 적용하면 두 컨테이너가 같은 네트워크 네임스페이스를 써서 체커가 `127.0.0.1`로 서버의 RCON을 조회할 수 있습니다. 서버마다 네임스페이스가 따로 있으므로 두 프로젝트에서 같은 내부 RCON 포트 `1234/TCP`를 사용할 수 있습니다. 호스트에는 각 프로젝트의 게임용 UDP 포트만 게시합니다. [Docker Compose 네트워크 모드](https://docs.docker.com/compose/how-tos/networking/#change-the-network-mode), [Docker 네트워크 공유](https://docs.docker.com/engine/network/#container-networks)

```mermaid
flowchart LR
    Client["외부 게임 클라이언트"] --> Host["공인 IP · 방화벽 · Docker 호스트"]
    subgraph Main["servers/astroneer-main · 공유 네트워크"]
        A["Astroneer"]
        C1["Rust 체커"]
        C1 -->|"127.0.0.1:1234/TCP · RCON 통계"| A
        C1 --> H1["checker 컨테이너 헬스 상태"]
    end
    subgraph Second["servers/astroneer-second · 공유 네트워크"]
        B["Astroneer"]
        C2["Rust 체커"]
        C2 -->|"127.0.0.1:1234/TCP · RCON 통계"| B
        C2 --> H2["checker 컨테이너 헬스 상태"]
    end
    Host -->|"8777/UDP"| A
    Host -->|"8778/UDP"| B
```

- **설정 읽기**. 체커는 자기 서버의 `./saved/Config/WindowsServer` 디렉터리를 읽기 전용으로 마운트합니다. 런처가 시작 중 설정을 만들 수 있으므로 파일이 나타날 때까지 `starting`으로 표시하고, 검사 때마다 현재 값을 읽습니다.
- **준비 상태 확인**. Rust 체커는 공유 네임스페이스에서 게임 UDP 포트의 바인딩을 확인하고, `DSServerStatistics`의 유효한 응답까지 받으면 `ready`로 판단합니다. Docker `healthcheck`는 체커 Unix 소켓의 `/readyz`를 확인합니다. [Docker 헬스체크](https://docs.docker.com/reference/dockerfile/#healthcheck)
- **시작과 재배포**. 게임 컨테이너가 시작된 뒤 체커를 띄우고, Steam 다운로드와 월드 초기화가 진행되는 동안 재시도합니다. 게임 컨테이너를 교체할 때는 같은 Compose 프로젝트에서 체커도 재생성해 새 네임스페이스에 연결합니다. [Compose 시작 순서](https://docs.docker.com/compose/how-tos/startup-order/)
- **외부 접속 확인**. 체커의 `ready`는 게임 서버의 로컬 준비 상태입니다. 공유기 포트 포워딩과 외부 클라이언트의 월드 진입은 외부 네트워크에서 검사하고 결과를 별도로 표시합니다.

관리 웹을 함께 띄울 때의 API, 스트리밍, 접근 권한은 [관리 웹 설계](server-management-architecture.md)에 정리했습니다.

### 컨테이너에서 실행 중인 게임 서버 확인

- 서버의 네트워크 네임스페이스에서 `[URL] Port`에 UDP 소켓이 바인딩되어 있는지 읽습니다. Docker가 호스트 포트를 게시했다는 정보는 별도로 기록합니다. 소켓 확인은 프로세스가 살아 있지만 응답하지 않는 경우를 구분하기 어렵습니다. [Linux UDP 소켓 동작](https://man7.org/linux/man-pages/man7/udp.7.html), [Docker 포트 게시](https://docs.docker.com/engine/network/port-publishing/)
- 현재 인스턴스의 `AstroServerSettings.ini`에서 `ConsolePort`와 `ConsolePassword`를 읽고, 공유 루프백으로 인증된 읽기 전용 `DSServerStatistics`를 실행합니다. TCP 연결만 열린 상태와 실제 통계 응답을 구분합니다. 예를 들어 JSON 객체의 `build`, `serverName`이 비어 있지 않은지 확인하고, 월드가 로드되어야 한다면 `saveGameName`도 확인합니다. 플레이어가 0명인 상태는 정상입니다. [RCON 연결 및 인증 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L50), [런처의 통계 검증 로직](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L1079)
- RCON은 비밀번호를 TCP로 전달하므로 컨테이너 내부 루프백에서 실행하고 `1234/TCP`는 게시하지 않습니다. 연결과 응답에 각각 제한 시간을 두고, TCP가 JSON을 여러 조각으로 전달할 수 있으므로 완전한 JSON을 파싱할 때까지 읽되 총 응답 크기에 상한을 둡니다. 체크 로그에는 비밀번호와 원본 설정을 남기지 않습니다. [RCON 인증 구현](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L60), [TCP 바이트 스트림 명세](https://www.rfc-editor.org/rfc/rfc9293.html)
- Docker `healthcheck`에는 위의 로컬 상태를 사용합니다. 첫 Steam 다운로드, Wine 초기화, 등록에 걸리는 시간을 측정해 `start_period`를 정합니다. 초기 운영값으로 검사 간격 30초, 제한 시간 5초, 연속 실패 3회를 두고 조정할 수 있습니다. `unhealthy` 상태와 `restart: unless-stopped`의 프로세스 종료 후 재시작은 서로 다른 동작입니다. [Docker 헬스체크 설정](https://docs.docker.com/reference/dockerfile/#healthcheck), [Docker 재시작 정책](https://docs.docker.com/engine/containers/start-containers-automatically/)

### 외부에서 게임 UDP 경로 확인

- **설치·변경 후 포트 포워딩 검사**. AstroTuxLauncher의 시작 전 검사를 이용합니다. 자체 UDP 응답기로 검증하는 경우에는 작업 시간에 게임 서버와 매핑이 비워진 상태에서만 같은 호스트 포트와 경로에 임시 응답기를 사용합니다. 외부 프로브 IP로 접근을 제한하고, 보낸 요청 ID와 받은 응답이 일치해야 성공으로 기록합니다. 사용을 마치면 응답기를 내리고 게임 서버를 시작합니다.
- **실행 중인 게임 포트 검사**. 호스트와 다른 인터넷 회선의 공식 클라이언트에서 해당 `공인IPv4:포트`로 접속해 월드 진입까지 확인합니다. 장애 분석 시 운영 호스트에서 해당 게임 포트의 송수신 UDP 트래픽을 관찰하면, 외부 요청이 호스트에 도달하는지와 응답이 나가는지를 확인할 수 있습니다. 월드 진입 여부는 클라이언트에서 판단합니다. [게임 클라이언트 접속 절차](https://nodecraft.com/support/games/astroneer/how-to-join-your-astroneer-server)
- **상시 UDP 경로 모니터링이 필요한 경우**. 게임이 사용하지 않는 별도 포트에 자체 응답기를 두고 외부 프로브에서 요청·응답을 확인할 수 있습니다. 이 결과는 해당 테스트 포트의 왕복 연결을 나타냅니다. 게임용 `8777/UDP`의 포워딩과 Astroneer의 게임 응답은 위 검사에서 확인합니다.

UDP에는 TCP 같은 연결 성립 절차가 없습니다. `connect()`와 `sendto()`의 성공은 목적지의 응답을 보장하지 않습니다. `ECONNREFUSED`가 관측되면 포트 도달 불가를 진단하는 데 도움이 되지만, 타임아웃은 필터링·손실·응답하지 않는 열린 소켓에서 모두 발생할 수 있습니다. 조사 중 Linux 루프백 시험에서 데이터그램을 받은 열린 소켓도 아무 응답을 보내지 않으면 검사 측에서 타임아웃이 발생하는 것을 재현했습니다. 일반적인 `nc -z -u` 성공이나 `ping`만으로 게임 서버 상태를 녹색으로 표시하지 않습니다. [RFC 768](https://www.rfc-editor.org/rfc/rfc768), [Linux udp(7)](https://man7.org/linux/man-pages/man7/udp.7.html)

### 인스턴스별 결과와 검증 기준

서버 식별자는 `servers/<서버이름>`의 Compose 프로젝트 이름을 사용합니다. 내부 게임 포트는 `Engine.ini`, 외부 접속 대상은 운영자가 설정한 공인 주소와 게시 포트, RCON 값은 각 서버의 `AstroServerSettings.ini`에서 읽습니다. 한 서버의 결과가 같은 공인 IP를 공유하는 다른 서버에 적용되지 않도록 `프로젝트 이름 + 공인 주소 + UDP 포트` 단위로 검사 시각과 상태를 기록합니다. [`servers` 운영 방식](dedicated-server.md#같은-호스트에-서버-추가하기)

| 운영 상황 | 남길 결과 |
| --- | --- |
| 컨테이너가 정지됨 | 로컬 `down` |
| 컨테이너가 기동 중이며 등록·RCON 준비가 진행 중 | 로컬 `starting` |
| UDP 소켓이 열려 있고 RCON 통계 응답이 유효함 | 로컬 `ready`, 외부 게임 접속 상태는 마지막 검사 결과 유지 |
| 로컬 `ready`이지만 외부 클라이언트의 월드 진입 실패 | 외부 접속 `failed`, 로컬 상태 유지 |
| 일반 UDP 데이터그램에 응답 없음 | 외부 게임 상태 `unknown`, 타임아웃을 원인 후보로 기록 |
| 외부 클라이언트가 해당 포트의 월드에 진입함 | 외부 접속 `passed`, 검사 시각 기록 |
| 외부 검사 기록이 없거나 마지막 성공이 오래됨 | 외부 게임 상태 `unknown`, 오래된 결과는 시각과 함께 표시 |

실서버 배포 뒤에는 두 인스턴스에서 각각 로컬 상태와 외부 접속을 먼저 확인합니다. 점검 시간에 한 서버만 내렸을 때 그 인스턴스의 로컬 상태만 바뀌는지, 외부 포워딩에 문제가 있을 때 로컬과 외부 결과가 독립적으로 표시되는지 확인합니다. 이번 조사에서 검증한 범위는 공개 소스와 명세, 커뮤니티 API의 대상 미지정 응답, Linux 루프백 UDP 동작입니다. 실제 Astroneer 클라이언트 접속과 실행 중인 게임 서버의 UDP 상태 질의는 실측하지 않았습니다.
