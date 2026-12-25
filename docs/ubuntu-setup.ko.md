# Ubuntu 설치 매뉴얼: astroctl부터 게임 접속까지

Ubuntu에서 명령 한 줄로 K3s, astroctl, Playit, ASTRONEER 서버를 설치합니다. Playit 키와 서버 이름 같은 정보는 실행 중에 물어봅니다. 먼저 [1단계](#1-ubuntu-준비)와 [2단계](#2-playit-설정)를 준비한 뒤 [3단계](#3-설치-스크립트-실행)의 명령을 실행하세요.

각 단계를 직접 실행하거나 내부 구성을 알고 싶다면 [싱글 노드](wsl-single-node.ko.md)와 [멀티 노드](wsl-multi-node.ko.md) 매뉴얼을 보세요.

## 지원 환경

| 환경 | 노드 1대 | 노드 2대 |
| --- | --- | --- |
| Windows 11의 WSL 2 Ubuntu 24.04 | 지원 | 지원. 같은 PC의 배포판 2개 |
| Windows 11의 WSL 2 Ubuntu 26.04 | 지원 | 미검증 |
| 직접 설치한 Ubuntu 24.04 | 지원 | 미지원 |
| 직접 설치한 Ubuntu 26.04 | 미검증 | 미지원 |

x86_64와 systemd가 필요합니다. `sudo`를 쓸 수 있는 일반 사용자로 실행하세요. 80, 443, 6443, 10250번 TCP 포트가 비어 있어야 합니다.

2026-12-25 기준 확인 상태입니다. 26.04라고 적지 않은 항목은 24.04에서만 확인했습니다.

| 항목 | 상태 |
| --- | --- |
| 빈 Ubuntu 24.04에서 노드 1대 설치 | 검증. WSL 안의 격리된 컨테이너에서 게임 시작을 뺀 전 과정이 약 2분 40초에 끝났습니다. |
| 빈 WSL 2 Ubuntu 26.04에서 노드 1대 설치 | 검증. 시험용 터널 주소로 설치, `sudo` 암호 입력과 질문 응답, 다시 실행, 배포판 재시작 후 관리 서비스 복구를 확인했습니다. 실제 Playit 터널을 쓴 설치에서는 게임 등록과 Steam 접속도 확인했습니다. |
| `curl … \| bash`로 실행하고 터미널에서 질문에 답하기 | 검증 |
| 중간 실패 후 이어서 설치, 설치 후 다시 실행 | 검증 |
| 재부팅 후 관리 서비스 자동 복구 | 검증 |
| 키로 터널 주소 조회 | 검증 |
| 스크립트로 시작한 서버에 Steam 접속 | 검증. WSL 2 Ubuntu 26.04의 노드 1대에서 실제 Playit 터널로 약 30초 동안 접속했습니다. 24.04에서는 같은 구성을 단계별로 설치한 서버에서 접속을 확인했습니다. |
| 자동 시작 등록 | 검증. 등록한 작업만으로 WSL 재시작 후 두 배포판과 게임 서버가 돌아왔습니다. |
| 스크립트로 노드 2를 새로 연결 | 미검증. 같은 설정을 직접 적용했을 때는 동작했습니다. |
| WSL이 아닌 Ubuntu PC | 미검증 |

## 1. Ubuntu 준비

### WSL

PowerShell에서 배포판을 설치합니다. 노드를 2대로 만들려면 이름을 바꿔 한 번 더 실행합니다. 노드 1대라면 `Ubuntu-26.04`도 쓸 수 있습니다.

```powershell
wsl.exe --install Ubuntu-24.04 --name Astroneer-1
wsl.exe --install Ubuntu-24.04 --name Astroneer-2
```

배포판의 호스트 이름은 기본값이 PC 이름이라 서로 같습니다. 2대로 만들 때는 각 배포판의 `/etc/wsl.conf`에서 다르게 지정하고, PowerShell에서 `wsl.exe --terminate <배포판>`을 실행한 뒤 다시 켭니다.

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

1. [Playit](https://playit.gg)에 가입하고 에이전트를 만들어 **키**를 받습니다. 키는 64자리 16진수입니다.
2. [터널 화면](https://playit.gg/account/tunnels)에서 UDP 터널을 만듭니다. 게임 서버는 터널이 아니라 **포트**로 구분하므로 서버마다 UDP 포트가 하나씩 필요합니다.

| 항목 | 터널 1개로 서버 N대 | 터널 여러 개 |
| --- | --- | --- |
| Port type, Port count | UDP, **서버 수** | UDP, 모두 더해 서버 수 이상 |
| Local IP | `10.43.0.203` | 모두 `10.43.0.203` |
| Local port | 공개 포트의 **첫 번호** | 각 터널의 공개 포트와 **같은 번호** |
| PROXY protocol | 끔 | 끔 |
| Firewall | 접속할 사람의 공인 IP | 접속할 사람의 공인 IP |

Port count가 2 이상인 터널은 Playit 에이전트의 소스와 배포 파일로 확인했고 실제 터널로는 아직 검증하지 않았습니다. 공개 포트 번호는 터널끼리도 겹치면 안 됩니다. 만들 수 있는 포트 수는 Playit 계정에 따라 다릅니다.

터널이 여러 개면 서버를 터널에 하나씩 번갈아 배정합니다. 서버는 공인 주소와 포트를 하나만 등록하므로 부하는 접속자가 아니라 **서버 단위**로 나뉩니다. 노드가 2대면 홀수 번째 서버는 첫 번째 에이전트, 짝수 번째 서버는 두 번째 에이전트의 터널을 먼저 사용합니다. 터널마다 Local IP가 달라도 됩니다. 공인 주소와 포트는 스크립트가 키로 조회하고, 한 번 배정한 포트는 다시 실행해도 유지합니다.

> 에이전트 키 하나는 한 곳에서만 실행하세요. 노드가 2대면 에이전트도 2개를 만듭니다.

## 3. 설치 스크립트 실행

Ubuntu 터미널에서 실행합니다. 노드가 2대면 **노드 1에서만** 실행하세요. 노드 2에는 스크립트가 들어가서 설치합니다.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | ASTROCTL_LANG=ko bash
```

`ASTROCTL_LANG`에는 `ko`, `en`, `ja`를 쓸 수 있습니다. 지정하지 않으면 Ubuntu의 로캘을 따르며 WSL에서는 보통 영어로 나옵니다. 이 문서의 질문과 메시지는 한국어 기준입니다.

[최신 릴리스](https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest)에 첨부된 [`ubuntu-setup.sh`](../scripts/k3s/ubuntu-setup.sh)를 받아 바로 실행합니다. `sudo bash`가 아니라 일반 사용자의 `bash`로 실행하세요. 권한이 필요한 단계에서 `sudo` 암호를 묻습니다.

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
| 게임 서버 수 | 1 이상의 정수. [서버 수의 한계](#서버-수의-한계)를 참고하세요. |
| 관리용 ID | 서버마다 묻습니다. `astroctl start <ID>` 같은 명령과 월드 저장소 이름에 쓰며 **설치 후에는 바꿀 수 없습니다.** 영문 소문자로 시작하고 소문자, 숫자, 하이픈으로 15자까지 입력합니다. `servers`와 `game`은 쓸 수 없습니다. 기본값은 `factory`, `second`, `server-3`, `server-4` 순서입니다. |
| 게임에 표시할 서버 이름, 접속 암호, 소유자, 최대 인원 | 게임 서버마다 묻습니다. 영문, 숫자, ASCII 기호만 쓸 수 있습니다. |
| Windows 로그인 때 자동으로 켤까요? | WSL에서만 묻습니다. `yes`를 권장합니다. |

서버 수, 관리용 ID, 게임 설정을 잘못 입력하면 이유를 알려 주고 다시 묻습니다. 서버가 많으면 [설정 파일](#질문-없이-실행하기)을 쓰는 편이 빠릅니다.

소유자에 Steam 표시 이름을 넣으면 그 사람이 처음 접속할 때 서버 소유자로 등록됩니다.

WSL은 열린 창이 없으면 배포판을 끄고, 그러면 게임 서버도 꺼집니다. 자동 시작을 `yes`로 하면 배포판을 계속 켜 두는 작업을 Windows 작업 스케줄러에 등록합니다. 이 작업은 로그인할 때 시작되므로 `wsl.exe --shutdown`을 실행한 뒤에는 PowerShell에서 직접 시작하세요.

```powershell
Get-ScheduledTask -TaskName 'Astroneer WSL *' | Start-ScheduledTask
```

### 질문 없이 실행하기

값을 파일에 적어 두면 묻지 않습니다. 키와 암호가 들어 있으니 본인만 읽을 수 있게 하고 Git에 넣지 마세요. 값을 감싼 따옴표는 제거하고 읽습니다. 서버별 설정은 `SERVER_1_`, `SERVER_2_`, `SERVER_3_`처럼 번호로 구분합니다. 0.5.0 이하에서 쓰던 `FACTORY_`와 `SECOND_`도 1번과 2번 서버의 설정으로 읽습니다.

```sh
(umask 077; cat > ~/astro.env <<'EOF'
PLAYIT_KEY_1=<첫 번째 키>
PLAYIT_KEY_2=<두 번째 키>
NODE2_DISTRO=Astroneer-2
SERVER_COUNT=3
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<접속 암호>
SERVER_2_ID=moon
SERVER_2_NAME=My Moon
SERVER_2_PASSWORD=<접속 암호>
SERVER_3_ID=mars
SERVER_3_NAME=My Mars
SERVER_3_PASSWORD=<접속 암호>
AUTOSTART=yes
EOF
)
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  ASTROCTL_LANG=ko bash ubuntu-setup.sh --config ~/astro.env --yes &&
  rm ~/astro.env
```

설치가 끝나야 설정 파일을 지웁니다. 실패하면 원인을 고치고 마지막 명령을 다시 실행하세요. 파이프로 실행할 때는 `ASTROCTL_LANG=ko bash -s --` 뒤에 옵션을 적습니다.

| 옵션 | 동작 |
| --- | --- |
| `--config FILE` | 파일에서 값을 읽습니다. 없는 값은 물어봅니다. |
| `--yes` | 확인 질문을 건너뛰고 비어 있는 값에 기본값을 씁니다. |
| `--no-start` | 배포까지만 하고 게임은 켜지 않습니다. |
| `--help` | 전체 설정 키를 보여 줍니다. |

`--yes`를 쓸 때 서버 암호의 기본값은 **암호 없음**입니다.

### 서버 수의 한계

설치 스크립트는 서버 수를 따로 제한하지 않습니다. 실제 한계는 다음과 같습니다.

| 항목 | 한계 |
| --- | --- |
| `astro-router` v0.1.0 | 128대. 넘으면 릴레이가 시작되지 않으므로 스크립트가 설치 전에 알려 주고 멈춥니다. |
| Playit | 서버마다 UDP 포트 1개 |
| PC의 메모리, CPU, 디스크 | 스크립트가 확인하지 않습니다. 노드가 2대여도 게임은 모두 노드 1에서 실행됩니다. |

80대를 넘으면 K3s의 노드당 Pod 한도를 110개에서 250개로 늘리고 K3s를 다시 시작합니다. 게임은 한 대씩 차례로 시작하므로 서버가 많으면 오래 걸립니다. 서버 100대는 배포 파일과 API 서버에 적용하는 단계까지만 검증했고, 게임 100대를 실제로 실행해 보지는 않았습니다.

### 스크립트가 하는 일

| 순서 | 내용 | 만들어지는 것 |
| --- | --- | --- |
| 1 | 환경 점검, Playit 터널 조회 | |
| 2 | K3s v1.35.5 설치 | `~/.kube/config`, `~/.astroneer/storage` |
| 3 | Node.js 24, astroctl 0.10.0 설치 | `/usr/local/bin/astroctl` |
| 4 | 배포 파일, 인증서, 토큰 생성 | `~/.astroneer/site`, `~/.astroneer/pki` |
| 5 | 노드 2 연결 | 브리지 `astro-br0`, 네임스페이스 `astro-node2` |
| 6 | 서비스와 Playit 에이전트 배포, 관리 API 로그인 | 네임스페이스 `astro-router`, `astro-servers` |
| 7 | 게임 설정 기록 후 게임 시작 | PVC `saved-<ID>-0` |
| 8 | 공인 주소로 UDP 응답 확인 | |

중간에 실패하면 원인을 고친 뒤 같은 명령을 다시 실행하세요. 끝난 단계는 건너뜁니다. 이미 있는 월드, 인증서, Secret은 바꾸지 않습니다. 실행 중인 게임 서버는 기존 설정과 체커를 그대로 씁니다. 중지된 게임 서버에는 새 배포 설정을 적용하고 다시 시작합니다. 중지 상태로 두려면 `--no-start`를 붙이세요. `astroctl cluster upgrade`로 바꾼 게임 이미지는 유지합니다.

서버 전체를 업데이트하려면 `astroctl backup <ID> --context <CONTEXT>`로 월드를 백업하세요. 접속자가 모두 나가면 `astroctl stop <ID> --wait`로 중지하고 설치 스크립트를 다시 실행하세요. 스크립트가 서버를 다시 시작합니다.

### 게임 이미지 교체

새로 만드는 서버는 `ghcr.io/astroneer-cluster/astroneer-game-server` 이미지를 씁니다. 0.9.0 이하의 스크립트로 만든 서버는 스크립트를 다시 실행해도 이전 이미지(`ghcr.io/birdhimself/astroneer-server`)를 그대로 쓰고, 스크립트가 교체 명령을 알려 줍니다. 월드와 서버 설정은 이미지 밖에 있어서 교체해도 유지됩니다.

**astroctl 0.10.0 이상이 필요합니다.** 설치 스크립트를 다시 실행하면 함께 업데이트됩니다. `astroctl --version`으로 먼저 확인하세요. 0.9.0 이하의 `cluster upgrade`는 이미지만 바꾸고 시작 명령을 고치지 않아서 게임이 켜지지 않습니다.

```sh
ID=factory CTX=astroneer   # WSL은 CTX=astro-wsl
astroctl --json players "$ID"
astroctl backup "$ID" --context "$CTX"
astroctl stop "$ID" --wait
astroctl cluster upgrade "$ID" --context "$CTX" --image ghcr.io/astroneer-cluster/astroneer-game-server@sha256:6b148b5ba838d0c57c3ab7271c7a13bf2c32765582de23b67582b4abec56ed1e
```

마지막 명령은 미리보기입니다. `previous`에 나온 이미지를 적어 두고, 같은 명령에 `--apply`를 붙여 실행한 뒤 `astroctl start "$ID" --wait --timeout 1500`으로 시작하세요. 새 Pod가 게임 파일을 다시 내려받으므로 회선에 따라 20분 넘게 걸릴 수 있습니다. 15분이 지나 `startup_timeout`이 나와도 다운로드는 계속됩니다. 게임이 켜진 뒤 시작 명령을 한 번 더 실행하면 됩니다.

되돌리려면 서버를 중지하고 `--image`에 적어 둔 이전 이미지를 넣어 같은 방법으로 실행하세요. 0.9.0 이하의 설치 스크립트를 다시 쓰려면 먼저 이전 이미지로 되돌리세요. 그 스크립트는 중지된 서버의 시작 명령을 예전 것으로 바꾸므로 새 이미지가 켜지지 않습니다.

설치와 운영에 쓰는 파일은 모두 `~/.astroneer`에 있습니다.

| 폴더 | 내용 |
| --- | --- |
| `storage` | 월드. 서버마다 `pvc-<UID>_astro-servers_saved-<ID>-0` 폴더가 하나씩 있고, 게임 저장 파일과 설정은 그 안의 `world`에 있습니다. |
| `backup` | 월드 백업 |
| `pki` | 인증서와 관리 토큰 |
| `site`, `setup` | 배포 파일과 설치 작업 파일 |

월드의 위치는 월드를 처음 만들 때 정해집니다. 이전 스크립트로 만든 월드는 다시 실행해도 `/var/lib/rancher/k3s/storage`에 그대로 있고, 그 뒤에 추가한 서버의 월드만 `storage`에 만듭니다. 서버를 실행하는 동안에는 `storage`의 파일을 옮기거나 고치지 마세요.

이전 스크립트가 홈 폴더에 만든 `~/astro-setup`, `~/astro-pki`, `~/astro-site`와 매뉴얼의 `~/astro-backup`은 다시 실행할 때 이 폴더로 옮기고 `astroctl` 로그인 설정의 경로도 고칩니다. 직접 옮기거나 지우지 마세요. 옮긴 뒤에는 전에 받아 둔 스크립트를 쓰지 마세요. 인증서를 새로 만들어 관리 API 로그인이 실패합니다.

다시 실행하면 지난번 서버 수와 관리용 ID를 기본값으로 보여 줍니다. 월드가 있는 서버나 이미 연결한 노드 2가 입력에서 빠지면 중단합니다. 서버를 추가하려면 더 큰 수를 입력하세요. 기존 서버의 포트는 그대로 유지됩니다. 터널 주소가 바뀐 서버는 `astroctl stop <ID> --wait`로 중지한 뒤 다시 실행합니다.

Playit 키는 클러스터에서 읽지 않으므로 처음 쓴 키를 다시 입력하세요. 노드가 2대면 두 번째 키도 필요합니다. `--yes`로 실행해도 키가 없으면 배포 전에 중단합니다.

기존 인증서에 맞춰 처음 설치할 때 쓴 관리 API 호스트 이름을 입력하세요. `grep '"url"' ~/.astroneer/auth.json`으로 주소를 확인할 수 있습니다. Enter를 누르면 `astro.example.test`를 씁니다.

월드가 있는 서버는 이름, 접속 암호, 소유자, 최대 인원을 물어도 기존 설정을 유지하므로 Enter를 누르세요.

같은 명령은 항상 최신 릴리스의 스크립트를 받습니다. 서버를 추가하거나 새 버전에서 배포 설정이 바뀌면 릴레이나 Playit 에이전트가 재시작되어 접속이 잠시 끊길 수 있으니 접속자가 없을 때 실행하세요. 특정 버전을 쓰려면 주소의 `latest/download`를 `download/astroctl-v0.10.0`처럼 바꿉니다.

## 4. 게임 접속

스크립트가 끝나면 서버 주소와 외부 응답 수가 나옵니다. Steam의 **보기 → 게임 서버 → 즐겨찾기**에 `주소:포트`를 추가하고 접속합니다.

`외부 응답 없음`이면 Playit 방화벽에 현재 PC의 공인 IP가 있는지 확인하세요. 공인 IP는 `curl -4 https://api.ipify.org`로 확인합니다.

## 5. 운영

새 터미널을 열고 실행합니다. `factory` 자리에는 설치할 때 정한 관리용 ID를 넣습니다. 결과를 한국어로 보려면 먼저 `export ASTROCTL_LANG=ko`를 실행하세요.

```sh
astroctl list                                     # 서버 목록
astroctl status factory                           # 상태
astroctl players factory                          # 접속자
astroctl save factory --wait                      # 저장
astroctl stop factory --wait                      # 중지
astroctl start factory --wait --timeout 1500      # 시작
```

`~/.astroneer/pki`에는 관리 토큰과 인증서 키가 있으니 따로 백업하고 공유하지 마세요.

### Claude Code, Codex, agy로 관리하기

astroctl 0.8.0부터 사용할 수 있습니다. 설치 스크립트가 `~/.astroneer`에 에이전트용 규칙(`AGENTS.md`)과 모니터링, 관리 스킬을 함께 넣습니다. 이 폴더에서 실행하고 평소처럼 말하면 됩니다. Claude Code, Codex, agy는 서버가 있는 컴퓨터에 따로 설치하세요. WSL에서는 Windows가 아니라 Ubuntu 안에 설치합니다. agy는 공식 문서의 경로에 맞췄지만 아직 직접 시험하지 않았습니다.

```sh
cd ~/.astroneer
claude        # 또는 codex, agy
```

> 서버 상태와 접속자를 알려줘 · 월드를 백업해줘 · 접속이 안 되는 원인을 찾아줘

에이전트는 `astroctl --help`로 명령을 익히고, 서버를 중지하거나 월드를 바꾸기 전에 물어보도록 안내받습니다. 승인하기 전에 에이전트가 실행하려는 명령을 확인하세요.

이미 설치한 서버에서는 다음 명령으로 추가합니다.

```sh
sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init
```

서버 조회와 관리에는 보통 `sudo`가 필요 없습니다. K3s 재시작처럼 `sudo`가 필요한 작업까지 맡길 때만 sudo 암호를 `~/.astroneer/.env`에 저장하세요. 다음 명령은 암호를 화면이나 셸 기록에 남기지 않습니다. 암호가 바뀌면 다시 실행하세요.

```sh
bash -c 'umask 077; IFS= read -rsp "sudo 암호: " p; echo; printf "\nSUDO_PASSWORD=%s\n" "$p" >> ~/.astroneer/.env; chmod 600 ~/.astroneer/.env'
```

파일을 직접 만든다면 `SUDO_PASSWORD=암호`를 따옴표와 빈칸 없이 한 줄로 쓰고 `chmod 600 ~/.astroneer/.env`를 실행합니다.

> 암호가 그대로 저장되며, 에이전트가 관리자 권한으로 명령을 실행할 수 있게 됩니다. 필요할 때만 만들고 다른 곳에 복사하지 마세요. 필요 없으면 `rm ~/.astroneer/.env`로 지웁니다.

### 월드 백업과 복원

astroctl 0.7.0부터 사용할 수 있습니다.

```sh
ctx=astro-wsl      # 직접 설치한 Ubuntu에서는 astroneer
astroctl backup factory --context $ctx
ls ~/.astroneer/backup
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<파일 이름>            # 복원할 내용 확인
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<파일 이름> --apply    # 복원
```

- 백업은 `factory-20261225-150405.tar.gz` 같은 파일 하나로 생깁니다. 게임을 멈추지 않으며 접속자가 있어도 됩니다.
- 복원은 서버를 중지했다가 다시 시작하므로 접속자가 모두 나간 뒤 실행하세요. 현재 월드는 `factory-before-restore-...tar.gz`로 먼저 백업합니다.
- 서버 이름과 비밀번호 같은 설정은 복원하지 않고 현재 값을 유지합니다.
- 파일에 서버 비밀번호가 들어 있으니 공유하지 마세요. PC 고장에 대비해 다른 컴퓨터에도 복사해 두세요.

자세한 동작은 [CLI 안내서](../cli/docs/guide.ko.md#백업과-복원)에 있습니다.

### 관리자 등록

astroctl 0.7.0부터 사용할 수 있습니다. Steam 프로필의 URL이나 17자리 번호를 넣습니다.

```sh
ctx=astro-wsl      # 직접 설치한 Ubuntu에서는 astroneer
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context $ctx            # 진행 순서 확인
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context $ctx --apply    # 등록
```

서버를 중지했다가 다시 시작하므로 접속자가 모두 나간 뒤 실행하세요. 등록한 사람이 접속한 뒤 게임 메뉴에 **Server Admin**이 보이는지 확인하세요. 해제하려면 `--remove --apply`를 추가합니다.

### 게임 설정 바꾸기

스크립트는 새 월드를 만들 때만 게임 설정을 기록합니다. 이후에는 게임의 **Server Admin** 메뉴에서 바꾸거나, 서버를 중지하고 PVC의 `world/Config/WindowsServer/AstroServerSettings.ini`를 고칩니다. 항목은 [서버 설정 문서](server-properties.md)에 있습니다.

### Playit 키 바꾸기

스크립트를 먼저 받아 두고, 기존 Secret을 지운 뒤 다시 실행합니다. 스크립트가 실패하면 에이전트를 재시작하지 않으므로 기존 터널이 유지됩니다.

```sh
ctx=astro-wsl      # 직접 설치한 Ubuntu에서는 astroneer
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router delete secret playit-agent &&
  ASTROCTL_LANG=ko bash ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router rollout restart deploy/playit-agent
```

## 6. 문제 해결

| 메시지 또는 증상 | 조치 |
| --- | --- |
| `K3s가 쓸 포트를 ... 사용 중입니다` | 표시된 포트를 쓰는 프로그램을 끕니다. 다른 WSL 배포판의 K3s는 그 배포판에서 `sudo k3s-killall.sh`로 내립니다. |
| `UDP 터널이 없습니다` | 입력한 키의 에이전트에 터널이 연결되어 있는지 확인합니다. |
| `Local port를 공개 포트와 같게 바꾸세요` | Playit 터널의 Local port를 고칩니다. |
| `UDP 포트가 하나씩, 모두 ...개 필요하지만` | UDP 터널의 Port count를 늘리거나 터널을 더 만듭니다. 서버를 1대만 설치하는데 설정 파일에 `SECOND_`나 `SERVER_2_` 값이 있으면 `SERVER_COUNT=1`을 넣습니다. |
| `삭제하거나 종료한 WSL 배포판의 K3s 네트워크가 남아 있습니다` 또는 새로 설치할 때 `HTTPS 준비 시간이 초과됐습니다` | K3s가 있는 배포판을 `wsl.exe --unregister`로 지우거나 종료하면 포트 규칙이 남습니다. PowerShell에서 `wsl.exe --shutdown`을 실행한 뒤 설치 스크립트를 다시 실행합니다. 실행 중인 배포판이 모두 꺼집니다. |
| `이미 설치한 ... 서버가 입력에서 빠졌습니다` | 이미 설치한 모든 서버의 수와 관리용 ID를 입력합니다. |
| `노드 2가 연결된 클러스터입니다` | `NODE2_DISTRO`와 `PLAYIT_KEY_2`를 입력합니다. |
| `실행 중인 ... 서버의 주소가 터널과 다릅니다` | 저장하고 `astroctl stop <ID> --wait`로 중지한 뒤 다시 실행합니다. |
| `두 배포판의 호스트 이름이 같습니다` | 1단계의 `hostname`을 서로 다르게 지정합니다. |
| `Unable to read /etc/rancher/k3s/k3s.yaml`, `Could not read ... Check the context and its permissions` 또는 `... 조회 실패. 컨텍스트와 권한을 확인하세요` | `KUBECONFIG`가 없는 셸입니다. 지금 터미널에서는 `export KUBECONFIG=$HOME/.kube/config`를 실행합니다. 0.8.0 이상의 설치 스크립트를 다시 실행하면 bash, zsh, fish에 계속 적용되며, astroctl 0.8.0부터 astroctl 명령은 이 설정 없이도 됩니다. 그래도 나오면 `astroctl list`에서 서버 ID를 확인합니다. |
| WSL 창을 닫은 뒤 서버가 꺼짐 | 스크립트를 다시 실행하고 자동 시작 질문에 `yes`로 답합니다. 설정 파일을 쓴다면 `AUTOSTART=yes`를 넣습니다. |
| `cp: cannot create regular file '/hook/deno'` | 이 스크립트를 쓰지 않고 astroctl 0.2.0 이하로 배포한 클러스터에서 나옵니다. [싱글 노드 매뉴얼의 문제 해결](wsl-single-node.ko.md#wsl-재시작-후-게임-pod가-error일-때)대로 고칩니다. |

그 밖의 증상은 [싱글 노드](wsl-single-node.ko.md#문제-해결)와 [멀티 노드](wsl-multi-node.ko.md#문제-해결)의 문제 해결을 보세요.

## 삭제

직접 설치한 Ubuntu와 WSL에서 같은 명령을 사용합니다. `sudo`를 쓸 수 있는 일반 사용자로 실행하세요.

```sh
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh | ASTROCTL_LANG=ko bash
```

스크립트는 설치된 항목을 확인하고 필요한 것을 먼저 모두 묻습니다. 그다음 삭제할 항목을 보여 주고, 확인을 받은 뒤에만 삭제를 시작합니다.

| 질문 | 기본값 | 설명 |
| --- | --- | --- |
| 월드를 백업할까요? | `yes` | 실행 중인 게임을 종료해 월드를 저장한 뒤 `~/.astroneer/backup`에 백업하고 원본과 비교합니다. 여기까지 실패하면 아무것도 삭제하지 않고 게임을 다시 시작합니다. |
| 노드 2의 WSL 배포판 이름 | 그대로 둠 | 노드가 2대일 때만 묻습니다. 비워 두면 노드 1만 삭제하며, 노드 2는 나중에 그 배포판에서 같은 명령으로 삭제할 수 있습니다. |
| Node.js도 삭제할까요? | `no` | `/usr/local`에 설치된 Node.js가 있을 때만 묻습니다. 다른 프로그램이 쓰고 있을 수 있습니다. `yes`면 `/root/.npm`의 npm 파일도 지웁니다. |

> `no`로 답하면 월드는 백업 없이 사라지며 되돌릴 수 없습니다.

묻지 않고 기본값으로 삭제하려면 `ASTROCTL_LANG=ko bash -s -- --yes`로 실행합니다. 답은 `BACKUP`, `REMOVE_NODE`, `NODE2_DISTRO` 환경 변수로도 정할 수 있습니다.

| 삭제하는 것 | 남기는 것 |
| --- | --- |
| K3s와 게임 서버, Playit 에이전트, 월드 | `~/.astroneer/backup`의 백업 |
| `~/.astroneer`의 나머지 설치 파일, 인증서, 토큰, 에이전트용 파일 | `~/.astroneer`에 직접 넣거나 고친 파일. sudo 암호를 저장한 `.env`도 남으니 직접 지우세요. |
| kubeconfig의 이 클러스터 설정과 bash, zsh, fish의 `KUBECONFIG` 설정 | kubeconfig의 다른 클러스터 설정과 `.bak` 파일. 다른 클러스터 설정이 있으면 `KUBECONFIG` 설정도 남깁니다. |
| `/etc/hosts`의 관리 API 호스트 이름 | `/etc/wsl.conf`의 `generateHosts=false` |
| `astroctl` | `curl`, `openssl` 같은 Ubuntu 패키지와 직접 추가한 `ufw` 규칙 |
| Windows 자동 시작 작업, 노드 2와 브리지(WSL) | Playit 계정의 에이전트와 터널 |

- 이 스크립트로 설치하지 않은 프로그램이 K3s에 있으면 아무것도 바꾸지 않고 멈춥니다.
- `k3s-uninstall.sh`를 이미 실행했거나 삭제가 중간에 끊겼다면 스크립트를 다시 실행하세요. 남은 항목만 정리합니다.
- 게임 서버 하나나 노드 2만 삭제하는 기능은 없습니다. WSL 배포판은 네트워크를 함께 쓰므로 노드 2만 지워도 노드 1의 Pod 네트워크가 끊깁니다.
- 다시 설치한 뒤 `worlds-*.tar.gz`에서 월드를 되돌리려면 [월드 백업과 복원](#월드-백업과-복원)을 따르세요. 서버의 관리용 ID가 달라졌다면 `--from <이전 ID>`를 추가합니다.

## 호스트 발열과 자원 점검

설치 전 CPU 패키지 열 스로틀 누적 시간이 가동 시간의 1%를 넘거나, 스왑을 사용하거나, 로컬 Docker 컨테이너를 실행 중이면 경고를 표시하고 설치를 계속합니다. 미니 PC와 Apple T2 장치는 펌웨어와 팬 제어 데몬이 온도에 따라 정상적으로 팬 속도를 높이는지 확인하세요. 센서 파일이나 Docker 접근 권한이 없으면 해당 경고가 생략될 수 있습니다.
