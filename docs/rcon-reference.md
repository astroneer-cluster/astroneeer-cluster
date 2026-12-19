# 아스트로니어 전용 서버 RCON API

ASTRONEER Dedicated Server `1.47.12.0`에서 `DSServerStatistics`, `DSListPlayers`, `DSListGames`의 JSON 응답을 직접 확인했습니다. 검증은 `ghcr.io/birdhimself/astroneer-server:latest`에서 외부 네트워크와 공개 포트가 없는 임시 인스턴스로 진행했습니다. 두 TCP 연결에서 통계 명령을 반복해 각각 응답하는 것을 확인했고, 임시 월드를 저장해 저장 목록을 확인했습니다. 접속 이력이 없는 이름도 분류를 지정하면 목록에 추가되며, 첫 접속 전에는 GUID가 빈 문자열입니다. [AstroTuxLauncher 데이터 모델](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L326), [AstroneerRconClient 응답 명세](https://github.com/Esinko/AstroneerRconClient/blob/db0b842aab6bd5376fb816f193c3c33ec6c03d7d/README.md)

## DSServerStatistics

시험 서버에서 아래 필드를 모두 확인했습니다.

| 정보 | RCON 필드 | 판단 기준 |
| --- | --- | --- |
| 서버 식별과 버전 | `build`, `serverName`, `serverURL`, `ownerName` | `build`는 게임 실행 버전입니다. `serverURL`은 설정·보고된 접속 주소입니다. 외부 클라이언트 접속 성공 여부는 별도로 확인합니다. |
| 동시 접속과 제한 | `playersInGame`, `playersKnownToGame`, `maxInGamePlayers`, `playerActivityTimeout` | 현재 접속은 `playersInGame`입니다. `playersKnownToGame`은 게임이 기억하는 플레이어 수입니다. 비활동 시간 제한의 단위는 초입니다. |
| 활성 월드와 진행 시간 | `saveGameName`, `secondsInGame` | 활성 저장 이름과 게임 내 경과 시간입니다. 컨테이너의 실행 시간은 Docker 상태에서 확인합니다. |
| 게임 서버 프레임률 | `averageFPS` | 서버가 보고하는 평균값입니다. 초기화 직후나 접속자가 없을 때 낮게 측정될 수 있으므로 FPS 하나로 준비 상태를 판정하기 어렵습니다. |
| 접속 및 플레이 정책 | `hasServerPassword`, `isEnforcingWhitelist`, `creativeMode`, `isAchievementProgressionDisabled` | 접속 비밀번호 유무, 허용 목록 적용 여부, 크리에이티브 모드와 도전 과제 진행 설정입니다. 비밀번호의 유무는 불리언으로 전달됩니다. |

## DSListPlayers와 DSListGames

| 명령 | 응답과 항목 | 활용 |
| --- | --- | --- |
| `DSListPlayers` | `playerInfo` 배열. 항목은 `playerGuid`, `playerName`, `playerCategory`, `inGame`, `index`입니다. | 접속 이력과 이름으로 등록한 플레이어를 포함합니다. 현재 접속자는 `inGame=true`로 필터링합니다. 추방에는 `playerGuid`를 사용합니다. |
| `DSListGames` | `activeSaveName`과 `gameList` 배열. 저장 항목에는 `name`, `date`, `bHasBeenFlaggedAsCreativeModeSave`, `bHasBeenFlaggedAsGlitchwalkersSave`, `bHasBeenFlaggedAsMegatechSave`가 있었습니다. | 활성 월드와 저장 목록을 조회합니다. `date`는 `YYYY.MM.DD-HH.MM.SS` 문자열입니다. 공개 자료에서 이 값의 시간대는 확인되지 않았습니다. |

시험의 초기 월드에서는 `activeSaveName`이 `SAVE_1`이고 `gameList`가 빈 배열이었습니다. 활성 월드 이름과 디스크에 생성된 저장 항목은 이처럼 각각 확인해야 합니다. [런처의 플레이어·저장 모델](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L345), [저장 목록과 날짜 안내](https://haptic.gg/support/games/astroneer/console-commands)

## 체커에서 사용하는 정보

- `/status`는 서버 이름과 버전, 활성 월드, 현재·최대 접속 수, 평균 FPS, 비밀번호 유무와 허용 목록 상태를 제공합니다. 현재 접속 수는 `DSListPlayers`에서 계산하고, 목록을 읽지 못하면 통계의 `playersInGame`을 사용합니다.
- `/players`는 현재 접속 중인 플레이어의 ID, 이름, 역할을 반환합니다. `/saves`는 활성 월드와 저장 목록의 이름, 날짜, 크리에이티브 및 Glitchwalkers·Megatech 저장 표시를 반환합니다.
- CPU·메모리·컨테이너 로그·외부 UDP 도달 여부는 이 세 RCON 응답에서 확인되지 않았습니다. 운영 화면에 추가할 경우 Docker 지표와 외부 접속 시험에서 수집합니다.

같은 임시 인스턴스에 Rust 체커와 AstroTuxLauncher의 RCON 클라이언트를 동시에 연결해 두 쪽의 통계 조회가 계속 응답하는 것도 확인했습니다. 운영용 런처의 전체 시작·등록 과정과 외부 게임 접속은 별도 검증 대상입니다. [체커 실행 안내](server-healthcheck.md#rust-체커-실행)

## 체커 RCON API

서버별 `servers/<서버이름>/run/checker.sock`에 연결합니다. HTTP `Host` 값은 `localhost`를 사용합니다. 소켓에 접근할 수 있는 프로세스가 조회할 수 있고, 작업 요청은 소켓 소유 UID 또는 루트 UID에서 접수합니다.

| RCON 명령 | 체커 API |
| --- | --- |
| `DSServerStatistics` | `GET /rcon/statistics` |
| `DSListPlayers` | `GET /rcon/players` |
| `DSListGames` | `GET /rcon/saves` 또는 `GET /saves` |
| `DSSaveGame` | `POST /actions` `{"type":"save_world"}` 또는 `{"type":"save_world","name":"Backup"}` |
| `DSLoadGame` | `POST /actions` `{"type":"load_world","name":"SAVE_1"}` |
| `DSNewGame` | `POST /actions` `{"type":"create_world","name":"New World","mode":"standard"}` |
| `DSKickPlayerGuid` | `POST /actions` `{"type":"kick_player","player_id":"<현재 접속자의 GUID>"}` |
| `DSSetPlayerCategoryForPlayerName` | `POST /actions` `{"type":"set_player_category","player_name":"Player Name","category":"whitelisted"}` |
| `DSSetDenyUnlisted` | `POST /actions` `{"type":"set_whitelist","enabled":true}` |
| `DSServerShutdown` | `POST /actions` `{"type":"shutdown_server"}` |

- `GET /rcon/commands`에서도 명령과 API의 대응표를 확인할 수 있습니다. 조회 응답의 JSON 필드명은 `server_url`, `player_guid`처럼 스네이크 케이스입니다. 조회할 수 있는 최신 검사 결과가 없으면 `503`을 반환합니다.
- `save_world`에서 `name`은 선택 사항입니다. 새 이름을 지정하면 게임이 그 이름으로 저장하고 활성 월드의 저장 이름도 바꿀 수 있습니다. 기존 저장 항목의 시간만 바뀌면 자동 저장과 구분할 수 없어 `unknown`으로 기록합니다.
- `set_player_category`의 `category`는 `unlisted`, `whitelisted`, `blacklisted`, `admin`, `pending`, `owner` 중 하나입니다. `kick_player`는 현재 접속자로 확인된 GUID를 요구합니다.
- 관리 명령에서 받는 저장명과 플레이어 이름은 UTF-8 기준 128바이트까지입니다. 문자, 숫자, 내부 공백, 밑줄, 하이픈, 마침표를 사용할 수 있습니다.
- `create_world`의 `mode`는 `standard`가 기본값이며 `glitchwalkers`와 `megatech`도 요청할 수 있습니다. 전용 서버 `1.47.12.0`에서 `DSNewGame` 실행 시 Wine `10.19`, `11.20` 모두 게임 프로세스가 종료됐습니다. DLC 모드의 생성도 확인되지 않았습니다. 실행 후 월드 이름을 확인할 수 없으면 작업은 `unknown`입니다.
- `shutdown_server`는 게임 프로세스에 종료를 요청합니다. 작업 성공은 RCON 수신 중단을 확인했다는 뜻입니다. 이미지의 런처와 Compose 재시작 정책에 따라 게임이 다시 시작될 수 있습니다.

권한이 있는 사용자로 서버 디렉터리에서 실행합니다.

```bash
key=$(cat /proc/sys/kernel/random/uuid)
curl -i --unix-socket run/checker.sock http://localhost/actions \
  -H 'Content-Type: application/json' -H "Idempotency-Key: $key" \
  -d '{"type":"set_whitelist","enabled":true}'

operation_id='25f7c4a1-7bc6-4de0-8f0a-d4dd6dbf252a' # 응답의 operation_id로 교체
curl --unix-socket run/checker.sock "http://localhost/operations/$operation_id"
curl -N --unix-socket run/checker.sock http://localhost/events
```

새 요청은 `202`와 `operation_id`, `state`, 상대 조회 URL `status_url`을 반환합니다. 같은 사용자와 키로 같은 요청을 다시 보내면 `200`과 기존 작업 ID를 돌려줍니다. 키를 재사용해 내용을 바꾸면 `409`, 잘못된 JSON이나 인자는 `400`, 소켓에 접근할 수 있어도 조작 권한이 없으면 `403`, 서버가 준비되지 않았거나 대기열이 가득 차면 `503`입니다. 작업은 `queued`로 시작해 `succeeded`, `failed`, `unknown`, `cancelled` 중 하나로 끝납니다. `dispatching`은 발송 준비 중, `sent`는 명령을 전송했다는 뜻입니다. `/events`에서 `operation.updated`를 받고, 재연결 후 `GET /operations/{id}`로 최종 결과를 조회합니다. 체커가 전송 여부를 확인할 수 없는 작업은 자동 재전송하지 않습니다.

임시 서버에서 저장, 불러오기, 분류 변경, 허용 목록 전환, 종료를 API로 실행했습니다. SSE 작업 이벤트, 다른 UID의 조작 거부, 체커 재시작 후 작업 ID 재사용도 확인했습니다. 추방은 실제 서버에서 미접속 GUID의 거부를, 모의 RCON에서 접속 중인 GUID의 추방과 목록 갱신을 확인했습니다.

## 다른 콘솔 명령의 검증 범위

공개 커뮤니티 목록에는 `DSRenameGame`, `DSDeleteGame`, `DSBackupSaveGames`, `DSSetSaveGameInterval`, `DSSetBackupSaveGamesInterval`, `DSSetActivityTimeout`, `DSSetPassword`, `DSSetPlayerCategoryGuid`, `DSSetPlayerCategoryIdx`, `DSCreativeMode`와 크리에이티브 세부 설정도 나옵니다. 시험한 빌드에서 응답이나 요청한 상태 변경을 확인할 수 없었습니다. `DSTravel*`은 클라이언트 쪽 명령으로 분류됩니다. `/rcon/commands`는 전용 서버 관리용으로 구현한 명령을 반환합니다. [AstroneerRconClient 명령 비교표](https://github.com/Esinko/AstroneerRconClient/blob/db0b842aab6bd5376fb816f193c3c33ec6c03d7d/README.md#L105), [AstroTuxLauncher RCON 구현](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/rcon.py#L177)
