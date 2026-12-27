# 서버 설정

[English](../en/settings.md) · 한국어 · [日本語](../ja/settings.md)

게임 설정은 게임의 **Server Admin** 메뉴에서 바꾸는 것이 가장 간단합니다. 메뉴에 없는 항목은 서버를 중지하고 설정 파일을 고칩니다. 기본값은 dedicated server 1.47.12.0에서 확인한 값입니다.

## 설정 파일 고치기

접속자가 모두 나간 뒤 서버가 실행 중인 컴퓨터에서 진행하세요. `factory`는 서버의 관리용 ID로 바꿉니다.

```sh
astroctl stop factory --wait
file=$(sudo find ~/.astroneer/storage /var/lib/rancher/k3s/storage \
  -path '*_saved-factory-0/world/Config/WindowsServer/AstroServerSettings.ini' 2>/dev/null)
echo "$file"             # 경로가 하나 나와야 합니다
sudo nano "$file"
astroctl start factory --wait --timeout 1500
```

- 서버를 실행하는 동안 고치면 게임이 종료할 때 덮어쓸 수 있습니다.
- 고칠 항목은 모두 `[/Script/Astro.AstroServerSettings]` 구역에 있습니다.
- 파일에는 접속 암호와 관리 암호가 들어 있으니 공유하지 마세요.

## 접속과 권한

| 항목 | 기본값 | 설명 |
| --- | --- | --- |
| `ServerName` | 설치할 때 입력한 이름 | 서버 목록에 나오는 이름 |
| `ServerPassword` | 비어 있음 | 접속 암호. 비어 있으면 암호 없이 접속할 수 있습니다. |
| `MaximumPlayerCount` | `8` | 최대 접속 인원. 8명까지 지정할 수 있습니다. |
| `OwnerName` | 비어 있음 | 소유자로 등록할 사람의 Steam 표시 이름 |
| `OwnerGuid` | 비어 있음 | 소유자의 내부 ID. 소유자를 새로 정하려면 `OwnerName`을 입력하고 이 값을 `0`으로 바꾼 뒤 그 사람이 가장 먼저 접속합니다. 등록된 뒤에는 서버가 기록한 값을 유지하세요. |
| `DenyUnlistedPlayers` | `False` | `True`면 등록한 사람만 접속할 수 있습니다. 켜기 전에 소유자와 초대한 사람이 등록됐는지 확인하세요. |
| `PlayerProperties` | 비어 있음 | 사람마다 ID, 이름, 등급을 저장하는 항목. 직접 고치지 말고 **Server Admin** 메뉴나 [`astroctl admin`](operate.md#관리자-등록)을 쓰세요. |
| `PlayerActivityTimeout` | `0` | 움직임이 없는 사람을 내보낼 때까지의 시간(초). `0`이면 내보내지 않습니다. |

## 월드와 저장

| 항목 | 기본값 | 설명 |
| --- | --- | --- |
| `ActiveSaveFileDescriptiveName` | `SAVE_1` | 불러올 저장의 이름. 파일이 `MyBase$2026.12.19-20.00.00.savegame`이면 `MyBase`를 입력합니다. |
| `bLoadAutoSave` | `True` | 시작할 때 자동 저장을 불러옵니다. |
| `AutoSaveGameInterval` | `900` | 자동 저장 간격(초) |
| `BackupSaveGamesInterval` | `7200` | 게임이 저장 파일의 사본을 만드는 간격(초). [`astroctl backup`](operate.md#월드-백업과-복원)과는 별개입니다. |

490KB 월드에서 자동 저장할 때 서버의 전송이 약 0.16초 멈춘 적이 있습니다. 간격을 늘리면 멈추는 횟수가 줄지만, 서버가 비정상 종료되면 잃는 진행이 늘어납니다.

## 성능과 종료

| 항목 | 기본값 | 설명 |
| --- | --- | --- |
| `MaxServerFramerate` | `30.000000` | 접속자가 있을 때의 최대 FPS. 올리면 CPU를 더 씁니다. |
| `MaxServerIdleFramerate` | `3.000000` | 접속자가 없을 때의 최대 FPS |
| `bWaitForPlayersBeforeShutdown`, `bDisableServerTravel` | `False` | 공식 설명이 없습니다. 기본값을 유지하세요. |

## 바꾸지 말아야 할 항목

아래 항목은 설치 스크립트나 게임이 관리합니다. 바꾸면 접속이나 `astroctl`이 동작하지 않을 수 있습니다.

| 항목 | 이유 |
| --- | --- |
| `PublicIP`, `Engine.ini`의 `Port` | 플레이어가 접속하는 주소와 포트입니다. Playit 터널 또는 이 컴퓨터의 주소입니다. 서버를 시작할 때마다 다시 기록합니다. |
| `ConsolePort`, `ConsolePassword` | 관리 서비스가 게임에 명령을 보낼 때 씁니다. |
| `ServerGuid` | 서버의 고유 ID입니다. |
| `ServerAdvertisedName`, `HeartbeatInterval`, `VerbosePlayerProperties` | 서버 등록과 관리에 쓰는 값입니다. |

참고 자료: [System Era 전용 서버 안내](https://astroneer.space/dedicatedserver/), [AstroTuxLauncher 기본값](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L138)
