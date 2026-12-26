# 설치

[English](../en/install.md) · 한국어 · [日本語](../ja/install.md)

Ubuntu에서 명령 한 줄로 K3s, astroctl, Playit, ASTRONEER 서버를 설치합니다. 먼저 [1단계](#1-ubuntu-준비)와 [2단계](#2-playit-설정)를 준비한 뒤 [3단계](#3-설치)의 명령을 실행하세요. Playit 키와 서버 이름 같은 정보는 실행 중에 물어봅니다.

## 지원 환경

| 환경 | 노드 1대 | 노드 2대 |
| --- | --- | --- |
| Windows 11의 WSL 2 Ubuntu 24.04 | 지원 | 지원. 같은 PC의 배포판 2개 |
| Windows 11의 WSL 2 Ubuntu 26.04 | 지원 | 미검증 |
| 직접 설치한 Ubuntu 24.04 | 지원 | 미지원 |
| 직접 설치한 Ubuntu 26.04 | 미검증 | 미지원 |

- 표는 설치 스크립트가 직접 준비하는 구성입니다. 직접 설치한 Ubuntu 컴퓨터를 노드로 더 추가하려면 [노드와 저장소](cluster.md)를 따르세요.
- x86_64 CPU와 systemd가 필요합니다. arm64는 지원하지 않습니다.
- `sudo`를 쓸 수 있는 일반 사용자로 실행하세요.
- 80, 443, 6443, 10250번 TCP 포트가 비어 있어야 합니다.

2026-12-26, Ubuntu 24.04 가상 머신에서 설치, 두 번째 노드, 저장소, 삭제를 시험했습니다. 아직 확인하지 않은 것도 있습니다.

- 직접 설치한 Ubuntu 24.04는 가상 머신에서 설치와 삭제를 시험했습니다. 두 번째 노드는 [노드와 저장소](cluster.md)에 따라 직접 연결했습니다. 실제 PC와 게임 접속은 확인하지 않았습니다.
- WSL에서 서비스 이미지 v0.1.0으로 노드 2대를 시험했습니다. 설치 스크립트가 노드 2를 연결하는 과정은 시험하지 않았습니다. 컴퓨터 2대를 쓸 때 두 번째 노드에서 실제 게임을 실행하는 것과 노드 장애는 확인하지 않았습니다.
- 새 게임 이미지는 WSL 2의 노드 1대에서 한 명이 약 3분 동안 접속해 확인했습니다. 여러 명의 동시 접속과 긴 플레이는 확인하지 않았습니다.

### 설치 전 경고

스크립트는 다음 경우에 경고를 표시하고 설치를 계속합니다.

- CPU가 열 때문에 느려진 시간이 가동 시간의 1%를 넘을 때. 냉각과 팬 제어를 확인하세요. 미니 PC와 Apple T2 장치는 팬이 온도에 따라 빨라지는지 확인하세요.
- 스왑을 사용 중일 때
- Docker 컨테이너를 실행 중일 때

센서나 Docker를 읽을 권한이 없으면 경고가 나오지 않을 수 있습니다.

## 1. Ubuntu 준비

### WSL

PowerShell에서 배포판을 설치합니다. 노드가 1대라면 `Ubuntu-26.04`도 쓸 수 있습니다.

```powershell
wsl.exe --install Ubuntu-24.04 --name Astroneer-1
```

노드를 2대로 만들 때만 배포판을 하나 더 설치합니다.

```powershell
wsl.exe --install Ubuntu-24.04 --name Astroneer-2
```

두 배포판의 호스트 이름은 기본값이 PC 이름이라 서로 같습니다. 각 배포판의 `/etc/wsl.conf`에서 다르게 지정하고, PowerShell에서 `wsl.exe --terminate <배포판>`을 실행한 뒤 다시 켭니다.

```ini
[boot]
systemd=true

[network]
hostname=astroneer-1
```

### 직접 설치한 Ubuntu

`ufw`를 켜 두었다면 K3s 내부 통신을 허용합니다. 게임은 Playit으로 접속하므로 공유기의 포트 포워딩은 필요하지 않습니다.

```sh
sudo ufw allow from 10.42.0.0/16
sudo ufw allow from 10.43.0.0/16
```

## 2. Playit 설정

[Playit](https://playit.gg)은 공유기 설정 없이 외부에서 게임 서버에 접속하게 해 주는 터널 서비스입니다.

1. Playit에 가입하고 에이전트를 만들어 **키**를 받습니다. 키는 64자리 16진수입니다.
2. [터널 화면](https://playit.gg/account/tunnels)에서 UDP 터널을 만듭니다. 서버마다 UDP 포트가 하나씩 필요합니다. 터널 하나에 포트를 여러 개 넣거나, 터널을 여러 개 만들 수 있습니다.

| 항목 | 터널 1개로 서버 N대 | 터널 여러 개 |
| --- | --- | --- |
| Port type, Port count | UDP, **서버 수** | UDP, 모두 더해 서버 수 이상 |
| Local IP | `10.43.0.203` | 모두 `10.43.0.203` |
| Local port | 공개 포트의 **첫 번호** | 각 터널의 공개 포트와 **같은 번호** |
| PROXY protocol | 끔 | 끔 |
| Firewall | 접속할 사람과 이 컴퓨터의 공인 IP | 접속할 사람과 이 컴퓨터의 공인 IP |

- 공개 포트 번호는 터널끼리 겹치면 안 됩니다.
- 만들 수 있는 포트 수는 Playit 계정에 따라 다릅니다.
- Port count가 2 이상인 터널은 실제 터널로 아직 확인하지 않았습니다.
- 에이전트 키 하나는 한 곳에서만 실행하세요. 노드가 2대면 에이전트도 2개를 만듭니다.

공인 주소와 포트는 스크립트가 키로 조회합니다. 서버에 한 번 배정한 포트는 스크립트를 다시 실행해도 유지합니다. 터널이 여러 개면 서버를 터널에 번갈아 배정합니다. 노드가 2대면 홀수 번째 서버는 첫 번째 에이전트, 짝수 번째 서버는 두 번째 에이전트의 터널을 먼저 사용합니다.

## 3. 설치

Ubuntu 터미널에서 실행합니다. 노드가 2대면 **노드 1에서만** 실행하세요. 노드 2에는 스크립트가 들어가서 설치합니다.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | ASTROCTL_LANG=ko bash
```

`ASTROCTL_LANG`에는 `en`, `ko`, `ja`를 쓸 수 있습니다. 지정하지 않으면 Ubuntu의 로캘을 따르며 WSL에서는 보통 영어로 나옵니다. `sudo bash`가 아니라 일반 사용자의 `bash`로 실행하세요. 권한이 필요한 단계에서 `sudo` 암호를 묻습니다.

내용을 먼저 확인하려면 파일로 받아서 실행합니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
less ubuntu-setup.sh
ASTROCTL_LANG=ko bash ubuntu-setup.sh
```

| 질문 | 입력 |
| --- | --- |
| 첫 번째 Playit 에이전트 키 | 2단계에서 받은 키. 화면에 표시되지 않습니다. |
| 노드 2로 쓸 WSL 배포판 이름 | `wsl.exe --list`에 나오는 이름. 1대면 Enter |
| 두 번째 Playit 에이전트 키 | 노드가 2대일 때만 묻습니다. |
| 관리 API 호스트 이름 | 그대로 두려면 Enter |
| 게임 서버를 몇 대 설치할까요? | 1 이상의 정수. [서버 수의 한계](#서버-수의-한계)를 참고하세요. |
| 서버의 관리용 ID | 서버마다 묻습니다. `astroctl start <ID>` 같은 명령과 월드 저장소 이름에 쓰며 **설치 후에는 바꿀 수 없습니다.** |
| 게임에 표시할 서버 이름, 접속 암호, 소유자의 Steam 표시 이름, 최대 인원 | 서버마다 묻습니다. 영문, 숫자, ASCII 기호만 쓸 수 있습니다. |
| Windows 로그인 때 자동으로 켤까요? | WSL에서만 묻습니다. `yes`를 권장합니다. |

- 관리용 ID는 영문 소문자로 시작하고 소문자, 숫자, 하이픈으로 15자까지 입력합니다. 하이픈은 연달아 쓰거나 끝에 쓸 수 없습니다. `servers`와 `game`은 쓸 수 없습니다. 기본값은 `factory`, `second`, `server-3`, `server-4` 순서입니다.
- 소유자를 입력하면 그 사람이 처음 접속할 때 서버 소유자로 등록됩니다.
- 서버 수, ID, 이름, 암호를 잘못 입력하면 이유를 알려 주고 다시 묻습니다. Playit 키, 호스트 이름, 두 번째 노드가 잘못되면 멈추므로 다시 실행하세요.
- 자동 시작을 켜려면 `yes`를 모두 입력합니다. 다른 답은 모두 아니요로 처리합니다.

WSL은 열린 창이 없으면 배포판을 끄고, 그러면 게임 서버도 꺼집니다. 자동 시작에 `yes`로 답하면 배포판을 계속 켜 두는 작업을 Windows 작업 스케줄러에 등록합니다. 자세한 내용은 [WSL을 계속 켜 두기](operate.md#wsl을-계속-켜-두기)에 있습니다.

### 질문 없이 설치하기

[코딩 어시스턴트](assistant.md)가 필요한 값을 묻고 설치 스크립트를 실행할 수 있습니다. 직접 하려면 값을 파일에 적어 두세요. 그러면 묻지 않습니다. 키와 암호가 들어 있으니 본인만 읽을 수 있게 하고 Git에 넣지 마세요. 서버별 설정은 `SERVER_1_`, `SERVER_2_`처럼 번호로 구분합니다.

파일을 만들고 엽니다. 명령에 넣은 키와 암호는 셸 기록에 남으므로 편집기에서 입력하세요.

```sh
(umask 077; touch ~/astro.env) && nano ~/astro.env
```

아래 내용을 값만 바꿔 입력합니다. `Ctrl+O`와 `Enter`로 저장하고 `Ctrl+X`로 닫습니다.

```ini
PLAYIT_KEY_1=<첫 번째 키>
SERVER_COUNT=2
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<접속 암호>
SERVER_2_ID=moon
SERVER_2_NAME=My Moon
SERVER_2_PASSWORD=<접속 암호>
AUTOSTART=yes
```

스크립트를 실행합니다. 설치에 성공하면 마지막 명령이 파일을 지웁니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  ASTROCTL_LANG=ko bash ubuntu-setup.sh --config ~/astro.env --yes &&
  rm ~/astro.env
```

노드가 2대면 `PLAYIT_KEY_2=<두 번째 키>`와 `NODE2_DISTRO=Astroneer-2`를 추가합니다. 설치에 실패하면 원인을 고치고 마지막 명령을 다시 실행하세요.

| 옵션 | 동작 |
| --- | --- |
| `--config FILE` | 파일에서 값을 읽습니다. 없는 값은 물어봅니다. astroctl 0.11.0 이상은 이 옵션이 없을 때 `~/.astroneer/.env`가 있으면 그 파일을 씁니다. |
| `--yes` | 확인 질문을 건너뛰고 비어 있는 값에 기본값을 씁니다. 서버 암호의 기본값은 **암호 없음**입니다. |
| `--no-start` | 배포까지만 하고 게임은 켜지 않습니다. |
| `--help` | 전체 설정 키를 보여 줍니다. |

astroctl 0.11.0 이상에는 [노드와 저장소](cluster.md)를 정하는 `STORAGE_CLASS`와 `SERVER_1_NODE`, [터미널 없이 실행](assistant.md#설정-파일)할 때 쓰는 `SUDO_PASSWORD` 설정도 있습니다.

`curl`과 파이프로 실행할 때는 `ASTROCTL_LANG=ko bash -s --` 뒤에 옵션을 적습니다.

### 서버 수의 한계

| 항목 | 한계 |
| --- | --- |
| 스크립트 | 128대. 라우터가 더 많은 서버를 지원하지 않습니다. 넘으면 설치 전에 멈춥니다. |
| Playit | 서버마다 UDP 포트 1개 |
| PC의 메모리, CPU, 디스크 | 스크립트가 확인하지 않습니다. 기본값은 게임을 모두 노드 1에서 실행하는 것입니다. 노드가 2대여도 같습니다. 0.11.0 이상에서는 [새 서버를 다른 노드에 만들](cluster.md#새-서버를-다른-노드나-저장소에-만들기) 수 있습니다. |

게임은 한 대씩 차례로 시작하므로 서버가 많으면 오래 걸립니다. 서버 100대는 배포 단계까지만 확인했고, 실제로 함께 실행해 보지는 않았습니다.

### 스크립트가 하는 일

| 순서 | 내용 | 만들어지는 것 |
| --- | --- | --- |
| 1 | 환경 점검, 필요한 Ubuntu 패키지와 Node.js 24 설치 | |
| 2 | Playit 터널 조회, 요약 표시와 확인 | |
| 3 | K3s v1.35.5 설치 | `~/.kube/config`, `~/.astroneer/storage` |
| 4 | astroctl 0.11.0 설치 | `/usr/local/bin/astroctl`, `/etc/hosts`의 관리 API 호스트 이름. WSL에서는 `/etc/wsl.conf`의 `generateHosts=false`도 추가 |
| 5 | 배포 파일, 인증서, 토큰 생성 | `~/.astroneer/site`, `~/.astroneer/pki` |
| 6 | 노드가 2대면 노드 2 연결 | 브리지 `astro-br0`, 네임스페이스 `astro-node2` |
| 7 | 서비스와 Playit 에이전트 배포, 관리 API 로그인, 코딩 어시스턴트용 파일 준비 | 네임스페이스 `astro-router`, `astro-servers` |
| 8 | 게임 설정 기록 후 게임 시작 | PVC `saved-<ID>-0` |
| 9 | WSL에서 `yes`로 답했으면 Windows 자동 시작 등록 | 작업 `Astroneer WSL <배포판>` |
| 10 | 공인 주소로 UDP 응답 확인 | |

중간에 실패하면 원인을 고친 뒤 같은 명령을 다시 실행하세요. 끝난 단계는 건너뜁니다.

### 파일 위치

설치와 운영에 쓰는 파일은 모두 `~/.astroneer`에 있습니다.

| 폴더 | 내용 |
| --- | --- |
| `storage` | 월드. 서버마다 `pvc-<UID>_astro-servers_saved-<ID>-0` 폴더가 하나씩 있고, 게임 저장 파일과 설정은 그 안의 `world`에 있습니다. |
| `backup` | 월드 백업 |
| `pki` | 인증서와 관리 토큰. 따로 백업하고 공유하지 마세요. |
| `site` | 설치 스크립트의 배포 파일 |
| `setup` | 다음 실행에 필요한 서버 ID와 포트를 담은 `servers.env`, 마지막 배포 기록인 `apply.log`. 0.10.0 이하 버전은 `site.json` 같은 작업 파일과 내려받은 파일도 이곳에 남깁니다. 0.11.0 이상은 실패한 실행의 작업 파일만 `failed-run`에 두고, 설치 스크립트를 다시 실행할 때까지 남깁니다. `servers.env`를 뺀 나머지는 지워도 됩니다. |
| `.agents`, `.claude` | `astroctl init`이 만드는 [코딩 어시스턴트](operate.md#코딩-어시스턴트로-관리)용 선택 파일. `.agents/astroctl.sha256`은 직접 고친 파일을 구분하는 데 쓰이니 지우지 마세요. |

서버를 실행하는 동안에는 `storage`의 파일을 옮기거나 고치지 마세요. 0.6.0 이하의 스크립트로 만든 월드는 `/var/lib/rancher/k3s/storage`에 있을 수 있습니다.

### 다시 실행하기와 업데이트

서버를 추가하거나 새 버전으로 업데이트할 때는 같은 명령을 다시 실행합니다. 이미 있는 월드, 관리 토큰, 포트는 바꾸지 않습니다. 릴레이나 Playit 에이전트가 재시작되면 접속이 잠시 끊길 수 있으니 접속자가 없을 때 실행하세요.

관리 API의 인증서는 397일 동안 유효합니다. astroctl 0.11.0 이상은 만료 전 120일 안이나 만료된 뒤에 설치 스크립트를 실행하면 인증서를 갱신합니다. 그동안 게임은 계속 실행됩니다. 실행이 끝날 때마다 모든 인증서가 유효한 마지막 날짜를 알려 줍니다. 이 날짜에는 K3s가 365일 동안 발급하는 접속 인증서도 포함됩니다. 0.10.0 이하 버전은 인증서를 갱신하지 않습니다.

서버까지 업데이트하려면 다음 순서로 진행합니다.

1. `astroctl backup <ID> --context <컨텍스트>`로 월드를 백업합니다. 컨텍스트는 WSL에서 `astro-wsl`, 직접 설치한 Ubuntu에서 `astroneer`입니다.
2. 접속자가 모두 나가면 `astroctl stop <ID> --wait`로 중지합니다.
3. 설치 명령을 다시 실행합니다. 중지된 서버에 새 배포 설정을 적용하고 다시 시작합니다. 중지 상태로 두려면 `--no-start`를 붙이세요.

실행 중인 서버는 기존 설정을 그대로 씁니다. 게임 이미지는 스크립트가 바꾸지 않습니다. [게임 이미지 교체](operate.md#게임-이미지-교체)를 따르세요.

| 다시 실행할 때의 질문 | 입력 |
| --- | --- |
| Playit 키 | 처음 쓴 키. 클러스터에서 읽지 않으므로 다시 입력합니다. 노드가 2대면 두 번째 키도 필요합니다. |
| 관리 API 호스트 이름 | 처음 설치할 때 쓴 이름. `grep '"url"' ~/.astroneer/auth.json`으로 확인합니다. |
| 서버 수와 관리용 ID | 지난번 값이 기본값으로 나옵니다. 서버를 추가하려면 더 큰 수를 입력합니다. |
| 월드가 있는 서버의 이름, 암호, 소유자, 최대 인원 | Enter. 기존 설정을 유지합니다. 바꾸려면 [서버 설정](settings.md)을 보세요. |

`~/astro-setup`, `~/astro-pki`, `~/astro-site`, `~/astro-backup`은 이전 스크립트가 만든 폴더입니다. 다시 실행하면 `~/.astroneer`로 옮기니 직접 옮기거나 지우지 마세요. 옮긴 뒤에는 전에 받아 둔 스크립트를 쓰지 마세요.

특정 버전을 쓰려면 주소의 `latest/download`를 `download/astroctl-v0.11.0`처럼 바꿉니다.

## 4. 게임 접속

스크립트가 끝나면 서버 주소와 외부 응답 수가 나옵니다. Steam의 **보기 → 게임 서버 → 즐겨찾기**에 `주소:포트`를 추가하고 접속합니다. 서버와 게임의 버전이 같아야 합니다.

`외부 응답 없음`이 나오면 [문제 해결](troubleshooting.md#외부에서-응답이-없을-때)을 보세요. 접속한 뒤의 관리 방법은 [운영](operate.md)에 있습니다.

## 삭제

설치한 컴퓨터에서 `sudo`를 쓸 수 있는 일반 사용자로 실행하세요.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | ASTROCTL_LANG=ko bash
```

스크립트는 필요한 것을 먼저 모두 묻습니다. 그다음 삭제할 항목을 보여 주고, 확인을 받은 뒤에만 삭제를 시작합니다.

| 질문 | 기본값 | 설명 |
| --- | --- | --- |
| 먼저 월드를 백업할까요? | `yes` | 실행 중인 게임을 종료해 월드를 저장한 뒤 `~/.astroneer/backup`에 백업하고 원본과 비교합니다. 여기까지 실패하면 아무것도 삭제하지 않고 게임을 다시 시작합니다. |
| 노드 2의 WSL 배포판 이름 | 그대로 둠 | 노드가 2대일 때만 묻습니다. 비워 두면 노드 1만 삭제하며, 노드 2는 나중에 그 배포판에서 같은 명령으로 삭제할 수 있습니다. |
| Node.js도 삭제할까요? | `no` | `/usr/local`에 설치된 Node.js가 있을 때만 묻습니다. 다른 프로그램이 쓰고 있을 수 있습니다. |

> 백업 질문에 `no`로 답하면 월드가 백업 없이 사라지며 되돌릴 수 없습니다.

묻지 않고 기본값으로 삭제하려면 `ASTROCTL_LANG=ko bash -s -- --yes`로 실행합니다. 답은 `BACKUP`, `REMOVE_NODE`, `NODE2_DISTRO` 환경 변수로도 정할 수 있습니다.

| 삭제하는 것 | 남기는 것 |
| --- | --- |
| K3s와 게임 서버, Playit 에이전트, 월드 | `~/.astroneer/backup`의 백업 |
| `~/.astroneer`의 나머지 설치 파일, 인증서, 토큰, 에이전트용 파일 | `~/.astroneer` 바로 아래에 직접 넣은 파일과 고친 에이전트용 파일. 키와 암호가 든 `.env`도 남으니 직접 지우세요. |
| kubeconfig의 이 클러스터 설정과 bash, zsh, fish의 `KUBECONFIG` 설정 | kubeconfig의 다른 클러스터 설정과 `.bak` 파일. 다른 클러스터 설정이 있으면 `KUBECONFIG` 설정도 남깁니다. |
| `/etc/hosts`의 관리 API 호스트 이름 | `/etc/wsl.conf`의 `generateHosts=false` |
| `astroctl` | `curl`, `openssl` 같은 Ubuntu 패키지와 직접 추가한 `ufw` 규칙 |
| Windows 자동 시작 작업, 노드 2와 브리지(WSL) | Playit 계정의 에이전트와 터널 |

- `setup`, `pki`, `site`, `storage` 폴더는 직접 넣은 파일까지 모두 지웁니다.
- 0.10.0 이하의 스크립트는 `~/.astroneer/cluster`도 지웁니다. 설치 스크립트가 만든 폴더가 아니라 `astroctl cluster install`이 만들었거나 직접 만든 폴더이고, 예전 월드가 들어 있을 수 있으니 먼저 다른 곳으로 옮기세요. 그 뒤 버전은 이 폴더를 남깁니다.
- 이 스크립트로 설치하지 않은 프로그램이 K3s에 있으면 아무것도 바꾸지 않고 멈춥니다. K3s가 실행 중일 때만 확인할 수 있으니, 꺼져 있으면 `sudo systemctl start k3s`를 먼저 실행하세요.
- `k3s-uninstall.sh`를 이미 실행했거나 삭제가 중간에 끊겼다면 스크립트를 다시 실행하세요. 남은 항목만 정리합니다.
- 게임 서버 하나나 노드 2만 삭제하는 기능은 없습니다. WSL 배포판은 네트워크를 함께 쓰므로 노드 2만 지워도 노드 1의 Pod 네트워크가 끊깁니다.
- 다시 설치한 뒤 `worlds-*.tar.gz`에서 월드를 되돌리려면 [월드 백업과 복원](operate.md#월드-백업과-복원)을 따르세요. 서버의 관리용 ID가 달라졌다면 `--from <이전 ID>`를 추가합니다.
