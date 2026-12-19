# 아스트로니어 전용 서버 설치와 운영

Linux 호스트에서 Docker Compose와 `birdhimself/astroneer-docker`로 ASTRONEER 전용 서버를 실행합니다. 이 이미지는 Wine과 수정된 AstroTuxLauncher를 사용합니다. 컨테이너를 시작하면 런처가 Steam에서 Windows 전용 서버 앱(`728470`)을 내려받거나 업데이트한 뒤 실행합니다. 이미지의 `latest` 태그는 `linux/amd64`와 `linux/arm64`를 지원하며 접속 암호화는 기본으로 켜져 있습니다. [이미지 README](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md), [시작 스크립트](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [AstroTuxLauncher 설치 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/AstroTuxLauncher.py)

## 확인한 런타임과 서버 버전

2026년 12월 19일 기준입니다. Docker 이미지에 포함된 Wine과 Steam이 배포하는 전용 서버는 각각 업데이트됩니다.

| 항목 | 확인한 버전 | 근거 |
| --- | --- | --- |
| Docker 이미지 `ghcr.io/birdhimself/astroneer-server:latest` | Wine `10.19`, Kron4ek TkG Staging NTsync 빌드 | `linux/amd64` 이미지의 `/opt/wine/bin/wine --version` 출력은 `wine-10.19.r0.g02295978 ( TkG Staging NTsync )`입니다. `linux/arm64` 이미지 빌드 기록에도 같은 Wine 아카이브와 Box64 설치가 표시됩니다. [GHCR 이미지](https://github.com/birdhimself/astroneer-docker/pkgs/container/astroneer-server), [Kron4ek Wine 10.19 빌드](https://github.com/Kron4ek/Wine-Builds/releases/tag/10.19) |
| 원본 Dockerfile의 베이스 `ghcr.io/birdhimself/base-wine:latest` | Wine `11.20`, Kron4ek TkG Staging NTsync 빌드 | 지금 Dockerfile을 재빌드할 때 사용하는 베이스 후보입니다. 베이스의 `linux/amd64` 이미지에서 `wine-11.20.r0.g711f5be0 ( TkG Staging NTsync )`를 확인했습니다. [원본 Dockerfile](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/Dockerfile), [베이스 이미지](https://github.com/birdhimself/container-base-images/pkgs/container/base-wine) |
| WineHQ 안정판 | `11.0` | 2026년 1월 13일 공개됐습니다. [WineHQ 안정판 발표](https://www.winehq.org/news/2026011301) |
| WineHQ 최신 개발 릴리스 | `12.0-rc3` | 2026년 12월 18일에 공개된 릴리스 후보입니다. 이미지가 기반으로 삼는 Wine `10.19`는 2025년 11월 14일의 개발판입니다. [WineHQ 12.0-rc3 발표](https://www.winehq.org/news/2026121801), [WineHQ 10.19 발표](https://www.winehq.org/news/37) |
| ASTRONEER Dedicated Server, Steam App `728470` | 게임 버전 `1.47.12.0`, 공개 브랜치 Steam 빌드 `26592664` | Windows 디포 `728471`의 공개 매니페스트 `7449191566742934384`에서 `build.version`을 내려받아 `1.47.12.0-DS-SHP`를 확인했습니다. 공개 브랜치 업데이트 시각은 2026년 12월 16일 17:57 UTC입니다. [SteamDB 공개 브랜치](https://steamdb.info/app/728470/depots/), [Steam 앱 메타데이터](https://api.steamcmd.net/v1/info/728470) |

같은 이미지 내용을 재확인할 때 사용할 수 있는 멀티아키텍처 다이제스트는 `sha256:b5511bd49f528a4b7184d83010337ae606363204e6ef825ff37452dce093fc6e`입니다. 이 시점의 검증 범위는 `amd64` Wine 실행, `arm64` 이미지 빌드 기록, Steam 공개 디포의 버전 파일입니다. 실제 게임 접속 호환성은 별도 시험 항목입니다.

업스트림 Dockerfile을 `amd64`에서 공급자의 Wine `11.20` 베이스 다이제스트로 재빌드했고, 기존 배포 이미지와 같은 AstroTuxLauncher 커밋(`b9529fd`)을 사용했습니다. 재빌드한 이미지에서도 Wine `11.20` 실행을 확인했습니다. 이 결과는 이미지 빌드와 Wine 실행에 해당하며, 전용 서버 `1.47.12.0`의 기동·월드 로드·실제 접속은 별도의 호환성 시험으로 확인합니다.

## 1. 설치 전 확인

- 호스트에 [Docker Engine과 Compose 플러그인](https://docs.docker.com/compose/install/linux/)을 설치하고 `docker compose version`으로 확인합니다. 호스트가 이미지 레지스트리와 Steam에 접속할 수 있어야 합니다.
- 인터넷에서 직접 접속하려면 외부에서 도달할 수 있는 공인 IPv4와 게임용 UDP 포트가 필요합니다. 공유기 뒤에 있다면 호스트의 LAN 주소로 UDP 포트를 전달할 수 있어야 합니다. [System Era 자체 호스팅 안내](https://astroneer.space/dedicatedserver/)
- Steam과 PS4는 자체 호스팅 서버에 접속할 수 있습니다. Epic Games판도 커뮤니티 위키에 자체 호스팅 지원 대상으로 안내되어 있습니다. Xbox와 Microsoft Store/Game Pass PC판은 해당 플랫폼을 지원하는 공식 파트너 서버가 필요합니다. Nintendo Switch판은 전용 서버를 지원하지 않습니다. [System Era 전용 서버 FAQ](https://astroneer.space/dedicatedserver/), [공식 파트너 목록](https://blog.astroneer.space/p/astroneer-dedicated-server-providers-and-details/), [멀티플레이 위키](https://astroneer.wiki.gg/wiki/Multiplayer)

## 2. 첫 서버 만들기

작업 디렉터리 루트에서 `servers/_template`의 [Compose 템플릿](../../servers/_template/compose.yml)과 [`Engine.ini`](../../servers/_template/saved/Config/WindowsServer/Engine.ini)를 `servers/astroneer-main`에 복사합니다. 두 파일 모두 공식 설치 안내의 `8777/UDP`에 맞춰져 있습니다. 기존 서버를 이 포트로 옮기는 경우에는 [포트 변경 절차](server-properties.md#engineini)를 따릅니다. [System Era 포트 설정](https://astroneer.space/dedicatedserver/)

```bash
mkdir servers/astroneer-main &&
  cp -R servers/_template/. servers/astroneer-main/
```

`servers/astroneer-main/saved`에 이 서버의 설정과 저장 파일이 남으므로 컨테이너를 교체해도 같은 데이터를 사용할 수 있습니다. Docker Hub의 `docker.io/whalybird/astroneer-server:latest`도 사용할 수 있습니다. `experimental`은 시험용 태그입니다. [이미지 README](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md), [Docker 바인드 마운트](https://docs.docker.com/engine/storage/bind-mounts/)

```bash
cd servers/astroneer-main
docker compose config --quiet
docker compose pull
docker compose up -d
docker compose logs -f astroneer
```

첫 실행 시 서버 파일을 다운로드하고 `./saved/Config/WindowsServer/`의 `Engine.ini`에 누락된 설정을 채우고 `AstroServerSettings.ini`를 생성합니다. 로그의 `Dedicated Server ready!`는 서버가 등록을 완료했다는 뜻입니다. 로그 화면은 `Ctrl+C`로 닫을 수 있으며 컨테이너는 백그라운드에서 계속 실행됩니다. [AstroTuxLauncher 서버 시작 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py), [Docker Compose 로그](https://docs.docker.com/reference/cli/docker/compose/logs/)

## 3. 서버 이름, 소유자, 공개 주소 설정하기

먼저 `docker compose stop astroneer`로 서버를 정지합니다. `./saved/Config/WindowsServer/AstroServerSettings.ini`의 기존 `[/Script/Astro.AstroServerSettings]` 섹션에서 다음 항목을 수정합니다. 예시의 이름과 비밀번호는 실제 값으로 바꿉니다.

```ini
[/Script/Astro.AstroServerSettings]
ServerName=Our Astroneer Server
OwnerName=YourSteamDisplayName
OwnerGuid=0
ServerPassword=YOUR_JOIN_PASSWORD
```

`PublicIP`에 호스트가 사용하는 공인 IPv4가 들어갔는지 확인합니다. 런처는 값이 비어 있거나 유효한 공인 주소가 아니면 외부 서비스로 주소를 조회합니다. 조회에 실패했거나 공인 IP가 바뀌었다면 `PublicIP`에 현재 공인 IPv4를 직접 입력합니다. [AstroTuxLauncher 설정 코드](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/astro/dedicatedserver.py#L165), [공인 IP 조회 관련 이슈](https://github.com/birdhimself/astroneer-docker/issues/18)

호스트 방화벽과 클라우드 보안 그룹에서 `8777/UDP`를 허용합니다. 공유기를 쓰는 경우 외부 `8777/UDP`를 Docker 호스트의 LAN IP와 `8777/UDP`로 전달합니다. 해당 포트가 이미 사용 중이면 [`Engine.ini`와 Compose에서 포트를 함께 변경](server-properties.md#engineini)합니다. [Docker 포트 매핑](https://docs.docker.com/engine/network/port-publishing/), [System Era 자체 호스팅 안내](https://astroneer.space/dedicatedserver/)

```bash
docker compose up -d
docker compose ps
docker compose port --protocol udp astroneer 8777
```

게임의 **Dedicated Servers → Add Dedicated Server**에서 `공인IPv4:8777`을 등록하고 접속합니다. `OwnerName`과 일치하는 Steam 표시 이름으로 소유자가 먼저 접속한 뒤 **Server Admin** 메뉴가 열리는지 확인합니다. 권한이 등록되면 서버가 `OwnerGuid`를 기록합니다. [System Era 소유자 설정](https://astroneer.space/dedicatedserver/), [업스트림 관리자 등록 안내](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#making-yourself-admin)

## 같은 호스트에 서버 추가하기

서버마다 `servers/<서버이름>` 디렉터리 하나를 사용합니다. Compose는 기본적으로 디렉터리 이름을 프로젝트 이름으로 사용하므로, 다른 프로젝트와 겹치지 않는 이름을 지정합니다. 각 프로젝트는 자기 디렉터리의 `saved`에 설정과 월드를 저장합니다. [Docker Compose 프로젝트 이름](https://docs.docker.com/compose/how-tos/project-name/), [Docker 바인드 마운트](https://docs.docker.com/engine/storage/bind-mounts/)

| 서버 디렉터리 | 외부 접속 주소 예시 | 저장 위치 |
| --- | --- | --- |
| `servers/astroneer-main` | `공인IPv4:8777` | `servers/astroneer-main/saved` |
| `servers/astroneer-second` | `공인IPv4:8778` | `servers/astroneer-second/saved` |

1. 작업 디렉터리 루트에서 두 번째 서버용 템플릿을 복사합니다.

   ```bash
   mkdir servers/astroneer-second &&
     cp -R servers/_template/. servers/astroneer-second/
   ```

2. 실행 전에 `servers/astroneer-second/compose.yml`의 포트 매핑을 `"8778:8778/udp"`로 바꿉니다. 같은 디렉터리의 `saved/Config/WindowsServer/Engine.ini`에서도 `Port=8778`로 맞춥니다. 세 번째 서버부터는 호스트에 게시된 게임용 UDP 포트와 겹치지 않는 값을 사용합니다. [게임 서버 포트 설정](server-properties.md#engineini)
3. 작업 디렉터리 루트에서 아래 명령을 실행합니다. 처음 실행한 뒤 [서버 이름과 소유자 설정](#3-서버-이름-소유자-공개-주소-설정하기)을 적용합니다. 같은 공인 IPv4를 쓰는 서버는 게임 포트로 구분합니다. 외부에 공개할 경우 두 번째 서버의 `8778/UDP`도 방화벽과 공유기에 반영합니다.

   ```bash
   cd servers/astroneer-second
   docker compose config --quiet
   docker compose up -d
   docker compose port --protocol udp astroneer 8778
   ```

## 운영 명령

관리할 서버의 `servers/<서버이름>` 디렉터리에서 실행합니다.

| 작업 | 명령 또는 위치 |
| --- | --- |
| 상태 확인 | `docker compose ps` |
| 최근 로그 확인 | `docker compose logs --tail=100 astroneer` |
| 런처 콘솔 열기 | `docker compose attach astroneer` |
| 콘솔에서 저장 | `savegame save`를 입력하고 저장 완료를 확인 |
| 콘솔에서 빠져나오기 | `Ctrl+P`, `Ctrl+Q`를 차례로 입력합니다. 콘솔에 연결된 상태에서 `Ctrl+C`를 누르면 서버 종료가 요청됩니다. |
| 정지 | `docker compose stop astroneer` |
| 기동 및 Compose 변경 반영 | `docker compose up -d` |
| 컨테이너 이미지 갱신 | 백업 후 `docker compose pull`과 `docker compose up -d`를 차례로 실행 |

`docker compose pull`은 컨테이너 이미지를 받습니다. Steam의 게임 서버 파일은 컨테이너가 시작될 때 확인합니다. 서버와 클라이언트의 게임 버전을 맞춥니다. [시작 스크립트](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/entrypoint.sh), [런처 콘솔 명령](https://github.com/birdhimself/AstroTuxLauncher/blob/b9529fd8b9178991dc6e48a7f66238d15ab71d48/utils/interface.py#L315), [Docker Compose up](https://docs.docker.com/reference/cli/docker/compose/up/)

## 저장 파일 옮기기와 백업

- **기존 월드 사용**. 서버를 멈추고 `기지이름$2026.12.19-20.00.00.savegame` 형식의 파일을 `./saved/SaveGames/`에 복사합니다. `ActiveSaveFileDescriptiveName`에는 실제 파일 이름에서 `$` 앞부분만 지정하고 다시 시작합니다. [System Era 저장 파일 안내](https://astroneer.space/dedicatedserver/), [이미지 저장 경로](https://github.com/birdhimself/astroneer-docker/issues/16)
- **백업**. 서버가 동작 중이면 런처 콘솔에서 먼저 저장합니다. 콘솔에서 빠져나온 뒤 서버를 정지하고 `./saved` 전체를 보관합니다. 설정과 저장 파일을 함께 복원할 수 있으며 백업에는 접속 비밀번호가 들어갈 수 있습니다.
- **복원**. 서버를 정지하고 현재 `saved`를 다른 이름으로 보관한 다음, 백업한 `saved`를 `compose.yml` 옆에 복원합니다. `docker compose up -d`로 기동한 뒤 활성 월드와 소유자 권한을 확인합니다.

```bash
docker compose stop astroneer
mkdir -p backups
tar -czf "backups/astroneer-$(date +%Y%m%d-%H%M%S).tar.gz" saved
docker compose up -d
```

## 문제 해결

| 증상 | 확인할 내용 |
| --- | --- |
| 컨테이너가 실행 중이지만 서버가 표시되지 않음 | 로그에서 Steam 파일 다운로드와 서버 등록이 끝났는지 확인합니다. `PublicIP`가 실제 공인 IPv4인지, 게임 버전이 일치하는지 확인합니다. |
| 외부에서 접속할 수 없음 | `docker compose port --protocol udp astroneer 8777`로 매핑을 확인합니다. `8777`에는 해당 서버의 `Engine.ini`에 지정한 포트를 넣습니다. 호스트 방화벽, 클라우드 보안 그룹, 공유기의 포트 포워딩을 점검한 뒤 외부 네트워크에서 게임으로 접속을 시험합니다. 통신사 CGNAT가 적용되면 공유기에 포트 포워딩을 설정해도 직접 인바운드 접속이 불가능할 수 있습니다. |
| 외부에서는 접속되지만 같은 공유기 안에서는 실패함 | 공유기가 NAT 루프백을 지원하는지 확인합니다. [업스트림 LAN 접속 이슈](https://github.com/birdhimself/astroneer-docker/issues/20) |
| 설정이 복구되거나 변경이 반영되지 않음 | 정지 상태에서 INI를 편집했는지 확인합니다. [런처가 다시 쓰는 설정과 기본값](server-properties.md)을 확인합니다. |
| 컨테이너가 `saved`에 쓰지 못함 | 마운트 경로와 파일 소유권을 확인합니다. [컨테이너 환경 변수](server-properties.md#compose-환경-변수)에서 `FORCE_CHOWN`의 적용 범위를 확인할 수 있습니다. |
| 첫 임무에서 진행이 막힘 | 새 월드를 시작할 수 있는 경우, 기존 월드를 백업한 뒤 게임의 **Server Admin → Manage Game Session → Start a New Game**에서 새 세션을 만듭니다. [업스트림 해결 방법](https://github.com/birdhimself/astroneer-docker/blob/756ff3e7c45b1b8faa6e0f40a60979fead3d68d3/README.md#if-you-cant-progress-past-the-first-mission) |

각 설정의 키, 기본값, 수정 위치는 [전용 서버 설정 레퍼런스](server-properties.md)에서 확인할 수 있습니다.
자동 상태 확인과 외부 UDP 경로 검사는 [헬스체크 조사](server-healthcheck.md), Rust 체커와 관리 화면의 구성은 [관리 웹 설계](server-management-architecture.md)를 참고합니다.

여러 서버의 공개 게임 포트를 `8777/UDP`로 통일하는 조건과 정지 서버 자동 기동 규칙은 [같은 포트 라우팅과 자동 기동 검토](server-routing-and-lifecycle.md)를 참고합니다.
