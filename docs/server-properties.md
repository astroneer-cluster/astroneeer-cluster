# 아스트로니어 전용 서버 설정

설정 경로와 기본값은 [Docker Compose 설치 가이드](dedicated-server.md)의 `birdhimself/astroneer-docker` 구성을 기준으로 합니다. 표의 기본값은 AstroTuxLauncher가 새 설정 파일을 만들 때 사용하는 값입니다. 서버를 처음 실행해 파일을 생성한 뒤, `docker compose stop astroneer`로 정지하고 INI를 편집합니다. 저장 후 `docker compose up -d`로 적용합니다. [System Era INI 편집 안내](https://astroneer.space/dedicatedserver/), [런처의 설정 기본값과 생성 로직](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138)

## AstroServerSettings.ini

파일 경로는 `./saved/Config/WindowsServer/AstroServerSettings.ini`입니다. 아래 키는 모두 `[/Script/Astro.AstroServerSettings]` 섹션에 있습니다. 런처는 시작 시 이 섹션을 다시 작성해 누락된 키에 기본값을 채웁니다. 자료에서 찾은 키를 추가하기 전에 현재 런처가 그 키를 읽는지 확인합니다. [런처의 설정 읽기와 재작성 로직](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L165)

### 접속과 접근 권한

| 키 | 런처 기본값 | 동작 |
| --- | --- | --- |
| `ServerName` | `Astroneer Dedicated Server` | 클라이언트의 서버 목록에 표시되는 이름입니다. |
| `PublicIP` | 빈 값에서 자동 조회 | 서버 등록에 사용하는 공인 IPv4입니다. 포트는 `Engine.ini`에 지정합니다. 이미 유효한 값이 있고 공인 IP가 바뀌었다면 수동으로 갱신하거나 런처의 `OverwritePublicIP`를 설정합니다. |
| `ServerPassword` | 빈 값 | 접속 비밀번호입니다. 빈 값이면 비밀번호 입력 없이 접속을 시도할 수 있습니다. |
| `MaximumPlayerCount` | `8` | 최대 동시 접속자 수입니다. 이 구성의 슬롯 키는 `MaximumPlayerCount`이며 최대 8명 범위에서 설정합니다. |
| `OwnerName` | 빈 값 | 서버 소유자로 등록할 플레이어의 Steam 표시 이름입니다. |
| `OwnerGuid` | 빈 값 | 소유자의 고유 ID입니다. 지정할 때는 `OwnerName`과 함께 `0`을 설정하고 지정한 플레이어가 먼저 접속합니다. 등록 후에는 서버가 기록한 값을 유지합니다. |
| `DenyUnlistedPlayers` | `False` | `True`이면 허용 목록이 적용됩니다. 소유자와 초대할 플레이어의 권한을 확인한 뒤 켭니다. |
| `PlayerProperties` | 빈 목록 | 플레이어별 GUID, 이름과 역할을 저장하는 반복 항목입니다. 역할은 `Unlisted`, `Whitelisted`, `Blacklisted`, `Admin`, `Owner`입니다. 역할은 게임의 **Server Admin**이나 런처 콘솔에서 관리할 수 있습니다. |
| `PlayerActivityTimeout` | `0` | 플레이어의 비활동으로 접속을 종료하기까지의 시간입니다. 단위는 초이며 `0`은 시간 제한 없음입니다. |

[System Era 소유자·공인 IP 안내](https://astroneer.space/dedicatedserver/), [런처의 설정 키 정의](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [플레이어 역할 정의](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L10), [접속자 수 안내](https://www.gameserverkings.com/knowledge-base/astroneer/astroneer-dedicated-server/), [비활동 시간 설정](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### 월드와 저장

| 키 | 런처 기본값 | 동작 |
| --- | --- | --- |
| `bLoadAutoSave` | `True` | 서버를 시작할 때 자동 저장을 불러오도록 합니다. |
| `ActiveSaveFileDescriptiveName` | `SAVE_1` | 활성 월드의 저장 이름입니다. 기존 파일이 `MyBase$2026.12.19-20.00.00.savegame`이면 `MyBase`를 입력합니다. |
| `AutoSaveGameInterval` | `900` | 자동 저장 간격입니다. 단위는 초이며 기본값은 15분입니다. |
| `BackupSaveGamesInterval` | `7200` | 게임 서버가 저장 파일의 백업을 만드는 간격입니다. 단위는 초이며 기본값은 2시간입니다. `saved` 전체를 별도 위치에 보관하면 설정까지 복원할 수 있습니다. |

[System Era 저장 파일 형식](https://astroneer.space/dedicatedserver/), [런처의 저장 기본값](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [자동 저장과 백업 설정](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### 성능과 종료

| 키 | 런처 기본값 | 동작 |
| --- | --- | --- |
| `MaxServerFramerate` | `30.000000` | 서버 프레임률 상한입니다. |
| `MaxServerIdleFramerate` | `3.000000` | 접속자가 없을 때 적용되는 서버 프레임률 상한입니다. |
| `bWaitForPlayersBeforeShutdown` | `False` | 종료 시 플레이어 대기 동작과 관련된 플래그입니다. 대기 조건이 공식 안내에 명시되어 있지 않아 기본값을 유지합니다. |
| `bDisableServerTravel` | `False` | 서버의 맵·세션 전환과 관련된 플래그입니다. 전환에 적용되는 정확한 범위가 공식 안내에 명시되어 있지 않아 기본값을 유지합니다. |

[런처의 성능·종료 기본값](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [서버 프레임률 설정](https://dedicatedgaming.co.uk/news/astroneer-server-settings/)

### 런처 및 서버 내부 관리

| 키 | 런처 기본값 | 동작 |
| --- | --- | --- |
| `ServerGuid` | 자동 생성 | 서버의 고유 ID입니다. 기존 서버를 복원할 때는 백업한 설정의 값을 유지합니다. |
| `ServerAdvertisedName` | 빈 값 | 서버 목록에 광고되는 이름과 관련된 필드입니다. 일반적인 표시 이름은 `ServerName`을 수정합니다. |
| `ConsolePort` | `1234` | 런처가 사용하는 컨테이너 내부 TCP 관리 콘솔(RCON) 포트입니다. Compose의 공개 `ports`에는 게임용 UDP 포트만 게시합니다. |
| `ConsolePassword` | 자동 생성 | RCON 인증에 쓰는 값입니다. 플레이어 접속에는 `ServerPassword`를 사용합니다. |
| `VerbosePlayerProperties` | `True` | 플레이어 상세 정보 출력 설정입니다. 런처가 기존 INI를 불러올 때 `True`로 다시 씁니다. |
| `HeartbeatInterval` | `55` | 서버 등록 유지 신호와 관련된 간격입니다. 기본값을 유지합니다. |
| `ExitSemaphore` | 미설정 | 런처 설정 구조에 있는 선택적 종료 관련 필드입니다. 구체적인 동작이 공식 안내에 명시되어 있지 않아 기본값을 유지합니다. |
| `ShareCode` | 런처 정의 없음 | 일부 기본 INI 예시에 보이는 필드입니다. 이 런처의 설정 모델에 정의되어 있지 않아 재작성 과정에서 빠질 수 있습니다. |

[런처의 내부 설정과 재작성 로직](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138), [RCON 네트워크 검사](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L362), [Nodecraft 기본 INI 예시](https://nodecraft.com/support/games/astroneer/general-settings-overview)

## Engine.ini

각 서버의 파일 경로는 `servers/<서버이름>/saved/Config/WindowsServer/Engine.ini`입니다. 템플릿을 복사한 첫 서버는 `8777/UDP`를 사용합니다. [같은 호스트에 서버 추가하기](dedicated-server.md#같은-호스트에-서버-추가하기)

| 섹션과 키 | 이 이미지의 기본값 | 동작 |
| --- | --- | --- |
| `[URL]`의 `Port` | `7777` | 게임 서버가 컨테이너 안에서 수신하는 UDP 포트입니다. 이 설치 가이드에서는 공식 안내의 `8777`을 명시적으로 설정합니다. |
| `[SystemSettings]`의 `net.AllowEncryption` | `True` | 서버 연결 암호화입니다. 런처가 시작할 때 이 값을 설정합니다. 이미지의 기본값을 유지합니다. |
| `[/Script/OnlineSubsystemUtils.IpNetDriver]`의 `MaxClientRate`, `MaxInternetClientRate` | 각각 `1000000` | 엔진의 클라이언트 네트워크 전송률 제한입니다. 이 값은 런처에서 채웁니다. |

[System Era 포트 설정](https://astroneer.space/dedicatedserver/), [런처의 엔진 설정 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L226), [이미지 시작 스크립트](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh)

이미지의 기본 설정으로 실행했던 서버를 `8777/UDP`로 옮기려면 서버를 정지하고 `Engine.ini`의 기존 `[URL]` 섹션에서 `Port=8777`로 변경합니다. 런처도 이 값을 사용해 서버를 등록하므로 Compose의 포트 매핑은 `"8777:8777/udp"`로 맞춥니다. 방화벽, 공유기 포트 포워딩과 게임에 입력하는 주소도 같은 포트로 갱신한 뒤 `docker compose up -d`를 실행합니다. 다른 포트가 필요하면 같은 위치에 원하는 값을 지정합니다. [런처의 등록 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L765), [Docker 포트 매핑](https://docs.docker.com/engine/network/port-publishing/)

## Compose 환경 변수

아래 변수는 `compose.yml`의 `services.astroneer.environment`에서 설정합니다. Compose에서는 `"true"`, `"false"`처럼 문자열로 넣고 `docker compose up -d`로 반영합니다.

| 변수 | 기본값 | 동작 |
| --- | --- | --- |
| `DEBUG` | `false` | 자세한 런처 로그를 출력합니다. |
| `DISABLE_ENCRYPTION` | `false` | 이 기본값으로 게임 연결 암호화가 활성화됩니다. |
| `CREATE_LAUNCHER_CONFIG` | `true` | 컨테이너 시작 시 `/astrotux/launcher.toml`을 다시 만듭니다. 파일이 없으면 이 변수가 `false`여도 새로 생성합니다. 사용자 설정을 컨테이너 교체 후에도 사용하려면 기존 TOML을 준비하고 호스트에서 바인드 마운트한 뒤 이 값을 `false`로 둡니다. |
| `FORCE_CHOWN` | `false` | `true`일 때 시작 스크립트가 `/astrotux` 전체의 소유권을 컨테이너 실행 사용자로 재귀 변경합니다. `./saved`처럼 이 경로 안에 바인드 마운트한 호스트 파일도 대상입니다. |

`launcher.toml`의 `[launcher]`에는 네트워크 점검용 `CheckNetwork=true`와 매번 공인 IP를 다시 조회할지 정하는 `OverwritePublicIP=false`가 있습니다. `AutoUpdateServer`의 런처 기본값은 `true`이며, 이 이미지는 시작 스크립트에서 별도로 `install`을 호출합니다. [이미지 Compose 원본](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/compose.yml), [이미지 시작 스크립트](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [런처 TOML 기본값](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py#L123)
