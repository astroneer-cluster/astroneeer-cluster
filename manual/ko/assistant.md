# 코딩 어시스턴트

[English](../en/assistant.md) · 한국어 · [日本語](../ja/assistant.md)

Claude Code, Codex, Antigravity로 서버를 설치하고, 관리하고, 마지막에 모두 삭제할 수 있습니다. 하려는 일을 말하면 어시스턴트가 필요한 정보를 한 번에 묻고 설정 파일을 준비합니다. 키와 암호는 그 파일에 직접 입력합니다. 나머지는 어시스턴트가 진행합니다.

[시작하기](#시작하기) · [요청 예시](#요청-예시) · [설정 파일](#설정-파일) · [어시스턴트가 지킬 규칙](#어시스턴트가-지킬-규칙) · [작업별로 필요한 정보](#작업별로-필요한-정보)

> 설정 파일 `~/.astroneer/.env`와 `astroneer-setup`, `astroneer-cluster` 스킬은 astroctl 0.11.0 이상이 필요합니다. `astroctl --version`으로 확인하세요. Antigravity용 파일은 공식 문서에 맞췄지만 아직 직접 시험하지 않았습니다.

## 시작하기

서버가 있는 컴퓨터에 프로그램 하나를 설치합니다. WSL에서는 Windows가 아니라 Ubuntu 안에 설치하세요.

| 프로그램 | 설치 | 실행 | 스킬 호출 |
| --- | --- | --- | --- |
| [Claude Code](https://code.claude.com/docs) | `curl -fsSL https://claude.ai/install.sh \| bash` | `claude` | `/astroneer-setup` |
| [Codex](https://developers.openai.com/codex/cli) | `curl -fsSL https://chatgpt.com/codex/install.sh \| sh` | `codex` | `$astroneer-setup` |
| [Antigravity](https://antigravity.google/docs) | `curl -fsSL https://antigravity.google/cli/install.sh \| bash` | `agy` | `/astroneer-setup` |

### 서버를 설치하기 전

빈 폴더에서 프로그램을 실행하고 다음과 같이 요청합니다.

```text
https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/manual/ko/assistant.md
를 읽고 이 컴퓨터에 ASTRONEER 서버를 설치해줘. 필요한 정보는 먼저 모두 물어봐줘.
```

### 서버를 설치한 뒤

설치 스크립트가 세 프로그램용 안내와 스킬을 `~/.astroneer`에 준비합니다. 이 폴더에서 프로그램을 실행하세요.

```sh
cd ~/.astroneer
claude        # 또는 codex, agy
```

| 스킬 | 하는 일 |
| --- | --- |
| `astroneer-monitor` | 업데이트 확인, 상태·접속자·저장 목록·로그 조회, 랙 진단 |
| `astroneer-manage` | 서버 시작, 중지, 저장, 월드 백업과 복원, 관리자와 플레이어 관리, 서버 한 대와 월드 삭제 |
| `astroneer-setup` | 서버 추가, 업데이트, 전체 삭제 |
| `astroneer-cluster` | 노드 추가와 제거, Longhorn과 OpenEBS 설치, 월드를 다른 저장소로 옮기기 |

프로그램이 요청에 맞는 스킬을 고릅니다. 업데이트 확인과 서버 한 대 삭제는 astroctl 0.12.0 이상에서 지원합니다. [CLI를 업데이트](astroctl.md#cli만-설치하기)한 뒤 설치한 사용자 계정으로 다음 명령을 실행하세요. `--home`을 지정했다면 같은 폴더를 사용합니다.

```sh
astroctl --version
astroctl init
```

Codex, Claude Code, Antigravity용 지침과 스킬이 갱신됩니다. 직접 고쳐서 유지된 파일은 목록을 확인해 변경 내용을 직접 합치세요. 설치 폴더에서 새 어시스턴트 세션을 시작합니다.

## 요청 예시

| 이렇게 말하면 | 어시스턴트가 묻는 것 | 진행되는 일 |
| --- | --- | --- |
| "Moon Base라는 게임 서버를 4인용으로 추가해줘." | 관리용 ID, 소유자, 접속 암호를 쓸지 | 설정 파일에 서버를 추가합니다. 암호는 사용자가 파일에 입력하고, 그다음 설치 스크립트를 실행합니다. |
| "지금 다들 접속할 수 있어? 게임이 버벅거려." | 서버가 여러 대면 어느 서버인지 | 상태를 읽고 약 10초 동안 측정합니다. |
| "이 사람을 관리자로 등록해줘: `https://steamcommunity.com/profiles/…`" | 어느 서버인지 | 진행 순서를 보여 주고, 승인하면 서버를 다시 시작합니다. |
| "친구들만 들어올 수 있게 해줘." | 서버와 플레이어 이름 | 플레이어를 목록에 넣고 화이트리스트를 켭니다. |
| "내 기지를 부수는 사람을 내보내줘." | 접속자 중 누구인지 | 그 사람을 내보내고, 이름을 차단할지 묻습니다. |
| "뭔가 바꾸기 전에는 항상 월드를 백업해줘." | 없음 | 백업하고 파일 이름을 알려 줍니다. |
| "어제 월드로 되돌려줘." | 어느 백업인지 | 백업에 든 저장 목록을 보여 줍니다. 승인하면 현재 월드를 백업한 뒤 교체합니다. |
| "두 번째 컴퓨터를 노드로 추가해줘." | 주소, 사용자 이름, 그곳에서 실행할 서버. SSH 키로 접속하는 준비는 사용자가 합니다. | 컴퓨터를 연결하고 새 월드를 그곳에 만듭니다. |
| "Longhorn으로 월드를 두 컴퓨터에 모두 보관해줘." | 복사본 수, 옮길 월드 | Longhorn을 설치하고 백업을 거쳐 월드를 옮깁니다. |
| "astroctl과 Docker 이미지에 업데이트가 있는지 확인해줘." | 대상이 모호하면 어느 클러스터인지 | 새 버전과 확인하지 못한 항목을 알려 줍니다. |
| "factory 서버 한 대와 그 월드만 삭제해줘." | 점검할 시간과 월드 삭제에 대한 별도 승인 | 계획을 보여 주고 백업을 확인한 뒤 승인을 받습니다. 삭제 후 최종 백업을 알려 주고 나머지 서버를 확인합니다. |
| "월드만 남기고 전부 삭제해줘." | Node.js도 지울지 | 백업하고 삭제할 목록을 보여 준 뒤, 승인하면 나머지를 삭제합니다. |

## 설정 파일

`~/.astroneer/.env`에는 설치 스크립트에 전달할 답이 들어 있습니다. 사용자가 말한 내용은 어시스턴트가 적고, 사용자가 직접 입력할 곳은 `<…>`로 표시합니다.

```ini
PLAYIT_KEY_1=<Playit 에이전트 키>
SUDO_PASSWORD=<sudo 암호>
SERVER_COUNT=1
SERVER_1_ID=factory
SERVER_1_NAME=My Factory
SERVER_1_PASSWORD=<접속 암호, 없으면 비움>
SERVER_1_MAX_PLAYERS=8
```

터미널에서 파일을 열어 표시된 곳을 바꿉니다. `Ctrl+O`와 `Enter`로 저장하고 `Ctrl+X`로 닫은 뒤, 어시스턴트에게 계속하라고 말하세요.

```sh
nano ~/.astroneer/.env
```

- 키와 암호를 채팅에 적지 마세요. 어시스턴트는 입력이 끝난 파일을 열지 않도록 안내받습니다.
- 값은 등호 바로 뒤에 따옴표 없이 적으세요.
- `SUDO_PASSWORD`를 적어 두면 설치 스크립트와 어시스턴트가 `sudo`가 필요한 단계까지 진행합니다. 암호가 그대로 저장되고 관리자 권한을 주게 되므로 필요 없어지면 이 줄을 지우세요. 적지 않았다면 `sudo`가 필요한 명령은 터미널에서 직접 실행합니다.
- 나중에 서버를 추가하거나 업데이트할 때도 Playit 키가 필요하니 파일을 보관하세요.
- 모르는 키가 있거나 표시가 남아 있으면 설치 스크립트가 멈춥니다. 다른 내용은 넣지 마세요.
- 삭제 스크립트는 이 파일을 남깁니다. `rm ~/.astroneer/.env`로 직접 지우세요.

## 어시스턴트가 지킬 규칙

여기부터는 어시스턴트가 읽을 내용입니다.

1. **먼저 읽습니다.** 아래에서 해당 작업을 찾아 읽고, 그 작업이 연결하는 다른 문서의 해당 부분도 읽습니다. 다른 문서는 이 문서와 같은 폴더에 있습니다. 예를 들어 `install.md`는 `assistant.md` 옆에 있습니다. 기억하고 있는 내용보다 이 문서의 명령과 값을 따릅니다. 설치된 버전의 `--help`는 이 문서보다 우선합니다.
2. **알아낼 수 있는 것은 직접 확인합니다.** 작업에 적힌 조회 명령을 실행하고, 명령으로 알 수 있는 것은 사용자에게 묻지 않습니다. `--context`에 쓸 컨텍스트는 `astroneer`이고 WSL에서는 `astro-wsl`입니다. 명령마다 새 셸이 열린다면 `KUBECONFIG=~/.kube/config`와 다른 변수를 매번 다시 설정합니다.
3. **나머지는 한 번에 묻습니다.** 표에서 아직 모르는 항목을 모두 한 메시지에 담아 사용자의 언어로 묻고, 항목마다 기본값을 알려 줍니다. 이미 말한 것은 다시 묻지 않습니다. 필수 항목의 답이 모두 있을 때만 시작합니다.
4. **비밀 값은 채팅에 넣지 않습니다.** 키, 암호, 토큰을 묻지 않습니다. 설정 파일에 `<…>` 표시를 적고 사용자에게 바꿔 달라고 합니다. 그 뒤에는 파일을 열거나 출력하거나 복사하지 않습니다.
5. **계획을 보여 줍니다.** 무엇이 바뀌고, 어떤 서버가 중지되고, 누가 접속이 끊기고, 무엇이 삭제되는지 알린 뒤 승인을 기다립니다. 작업과 서버를 정확히 말한 요청은 그 작업만 승인한 것으로 봅니다. 월드 삭제는 언제나 따로 승인을 받습니다.
6. **끝까지 실행합니다.** 설치와 게임 시작은 30분쯤 걸릴 수 있으니 제한 시간을 길게 잡거나 백그라운드로 실행합니다. 설치 오류가 나면 메시지를 읽고 원인을 고친 뒤 설치 스크립트를 다시 실행합니다. 삭제가 중단되면 아래 복구 안내를 따릅니다. [문제 해결](troubleshooting.md)을 참고합니다. 오류를 넘기려고 월드, PVC, Pod, 네임스페이스를 삭제하지 않습니다.
7. **확인하고 알립니다.** 확인한 것, 확인하지 않은 것, Steam 접속처럼 사용자만 확인할 수 있는 것을 나누어 알립니다.

설정 파일에 쓰는 명령입니다.

```sh
# 파일을 만듭니다. 사용자만 읽을 수 있습니다. 이미 있으면 다음 명령으로 넘어갑니다.
(umask 077; mkdir -p ~/.astroneer; [ -e ~/.astroneer/.env ] || cat > ~/.astroneer/.env <<'END'
PLAYIT_KEY_1=<Playit 에이전트 키>
SERVER_COUNT=1
END
)

# 다른 값을 보지 않고 값 하나를 바꿉니다.
sed -i -e '/^SERVER_COUNT=/d' -e '$a\' ~/.astroneer/.env; echo 'SERVER_COUNT=2' >> ~/.astroneer/.env

# 사용자가 아직 입력하지 않은 값의 이름만 봅니다. 아무것도 나오지 않으면 모두 입력한 것입니다.
sed -n 's/=<.*>$//p' ~/.astroneer/.env

# 키를 보지 않고 형식만 확인합니다. 결과가 1이어야 합니다.
grep -cE '^PLAYIT_KEY_1=[0-9a-f]{64}$' ~/.astroneer/.env
```

어시스턴트에게는 `sudo`가 암호를 물어볼 터미널이 없습니다. `sudo -n true`가 실패하면 `sudo` 대신 `SUDO_ASKPASS=~/.astroneer/.agents/askpass sudo -A`를 씁니다. 이 작은 프로그램은 설정 파일의 `SUDO_PASSWORD`를 읽습니다. 암호를 출력하므로 직접 실행하지 않습니다. 설치 스크립트가 이 프로그램을 준비합니다. `ufw` 설정처럼 설치하기 전에 필요하면 먼저 받습니다.

```sh
mkdir -p -m 700 ~/.astroneer/.agents
curl -fsSLo ~/.astroneer/.agents/askpass https://raw.githubusercontent.com/astroneer-cluster/astroneeer-cluster/main/cli/agent/askpass.sh
chmod 700 ~/.astroneer/.agents/askpass
```

설치 스크립트를 실행하기 전에 이 복사본을 `rm ~/.astroneer/.agents/askpass`로 지웁니다. 남겨 두면 사용자가 만든 파일로 여겨 업데이트하지 않습니다.

사용자가 `sudo` 암호를 저장하고 싶어 하지 않으면 나머지를 모두 준비한 뒤, `sudo`가 필요한 명령이나 설치 스크립트를 터미널에서 직접 실행해 달라고 합니다.

## 작업별로 필요한 정보

**필수**는 답이 없으면 시작할 수 없다는 뜻입니다. **비밀**은 사용자가 설정 파일에 직접 입력한다는 뜻입니다.

설치 스크립트를 실행할 때마다 설정 파일에 다음 값이 있어야 합니다. 서버를 추가하거나, 업데이트하거나, 월드를 옮길 때도 마찬가지입니다. 무엇이든 중지하거나 삭제하기 전에 확인합니다.

| 설정 | 필요한 경우 | 확인 방법 |
| --- | --- | --- |
| `PLAYIT_KEY_1` | Playit을 쓸 때. 쓰지 않으면 설치 스크립트가 선택을 기억하므로 키가 필요 없습니다. | 위의 명령에서 1이 나옵니다. |
| `SUDO_PASSWORD` | `sudo -n true`가 실패할 때. 삭제 스크립트에도 필요합니다. | `grep -c -e '^SUDO_PASSWORD=[^<]' -e '^SUDO_PASSWORD=<.*[^>]$' ~/.astroneer/.env`에서 1이 나옵니다. |
 ~/.astroneer/.env`에서 1이 나옵니다. |
| `NODE2_DISTRO`, `PLAYIT_KEY_2` | WSL에 노드 2가 있을 때 | `kubectl -n astro-router get deployment playit-agent-2`에 나옵니다. |
| `API_HOST` | `astro.example.test`가 아닌 이름으로 설치했을 때 | `kubectl -n astro-router get ingress astro-api -o jsonpath='{.spec.rules[0].host}'` |

### 설치

문서: [설치](install.md)

먼저 확인합니다.

```sh
. /etc/os-release; echo "$ID $VERSION_ID"; uname -m; ps -p 1 -o comm=; id -u; hostname
grep -i microsoft /proc/sys/kernel/osrelease      # 결과가 있으면 WSL
ss -lnt | grep -E ':(80|443|6443|10250) '         # 결과가 없어야 합니다
grep -s '^ENABLED=yes' /etc/ufw/ufw.conf          # 결과가 있으면 ufw가 켜져 있음
nproc; free -h; df -h ~; ls -d ~/.astroneer ~/.kube 2>/dev/null
curl -fsSL https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh | bash -s -- --help | grep '^  PLAYIT '      # 결과가 없으면 Playit이 필요한 버전입니다
```

[지원 환경](install.md#지원-환경)에 없는 컴퓨터이거나, 포트를 이미 쓰고 있거나, `~/.kube/config`에 다른 클러스터가 있으면 멈추고 이유를 설명합니다. `ufw`가 켜져 있으면 설치하기 전에 [안내대로](install.md#직접-설치한-ubuntu) Pod 통신을 허용합니다.

마지막 명령의 결과가 없으면 배포된 설치 스크립트에는 Playit이 반드시 필요합니다. 이때는 `PLAYIT`을 묻지 말고 설정 파일에도 쓰지 않습니다. 설치 스크립트는 모르는 설정이 있으면 멈춥니다.

Playit을 쓰지 않으면 `PLAYIT=no`를 쓰고 `PLAYIT_KEY_1` 줄은 지웁니다. 채우지 않은 표시가 남아 있으면 설치 스크립트가 멈춥니다. 게임 포트에는 인터넷의 누구나 접속할 수 있어 접속 암호를 권한다는 것과, 이 방식의 Steam 접속은 아직 시험하지 않았다는 것을 설치 전에 사용자에게 알립니다.

| 설정 | 사용자에게 할 질문 | 쓸 수 있는 값 | 기본값 |
| --- | --- | --- | --- |
| `PLAYIT`, `PUBLIC_IP` | 0.13.0부터: Playit 터널을 쓸까요, 이 컴퓨터의 포트에 [직접 접속](install.md#playit-없이-접속하기)하게 할까요? | `yes` 또는 `no`. Playit을 쓰지 않으면 공인 IPv4 주소 | WSL이거나 이미 Playit을 쓰면 `yes`, 그 밖에는 `no`. 주소는 조회합니다. |
| `PLAYIT_KEY_1` | Playit을 쓸 때만: Playit 에이전트와 서버 수만큼의 UDP 포트가 있나요? 없으면 [Playit 설정](install.md#2-playit-설정)을 함께 진행합니다. | 필수, 비밀. 0-9와 a-f로 된 64자리 | |
| `SERVER_COUNT` | 게임 서버를 몇 대 설치할까요? | 1~128 | `1` |
| `SERVER_1_ID` | 명령에 쓸 짧은 ID를 무엇으로 할까요? 나중에 바꿀 수 없습니다. | 영문 소문자로 시작하고 소문자, 숫자, 하이픈으로 15자까지. 하이픈은 연달아 쓰거나 끝에 쓸 수 없습니다. `servers`, `game`은 제외 | `factory`, `second`, `server-3` |
| `SERVER_1_NAME` | 게임에 어떤 이름으로 표시할까요? | 영문, 숫자, ASCII 기호 | `Astroneer <ID>` |
| `SERVER_1_PASSWORD` | 접속 암호를 쓸까요? | 비밀. 영문, 숫자, ASCII 기호. 비우면 암호 없음 | 없음 |
| `SERVER_1_OWNER` | 소유자의 Steam 표시 이름은 무엇인가요? | 영문, 숫자, ASCII 기호 | 없음 |
| `SERVER_1_MAX_PLAYERS` | 최대 몇 명까지 접속하나요? | 1~8 | `8` |
| `STORAGE_CLASS` | WSL에서는 다른 컴퓨터를 추가할 수 없으니 묻지 않습니다. 컴퓨터 한 대면 충분한가요, 아니면 월드를 여러 컴퓨터로 옮길 수 있어야 하나요? 여러 대라면 먼저 기본값으로 설치합니다. 그다음 [노드와 저장소](cluster.md#저장소-고르기)에 따라 노드와 저장소를 추가하고 월드를 옮깁니다. | 스토리지 클래스 이름 | `local-path` |
| `AUTOSTART` | WSL에서만: Windows에 로그인할 때 서버를 자동으로 켤까요? | `yes` 또는 `no` | `no`. `yes`를 권합니다. |
| `NODE2_DISTRO`, `PLAYIT_KEY_2` | WSL에서 사용자가 노드 2대를 원할 때만: 노드 2로 쓸 배포판은 무엇인가요? | `wsl.exe --list`에 나오는 이름. 키는 비밀입니다. | 없음 |
| `SUDO_PASSWORD` | `sudo` 암호를 파일에 저장할까요, 아니면 설치 스크립트를 직접 실행할까요? `sudo -n true`가 성공하면 묻지 않습니다. | 비밀 | |

다른 서버는 `SERVER_2_`, `SERVER_3_`처럼 번호로 구분합니다. ID, 이름, 접속 암호를 쓸지, 소유자, 인원은 서버마다 묻습니다. 호스트 이름 `API_HOST`는 바꿀 일이 거의 없으니 묻지 말고 기본값을 씁니다.

승인을 받은 뒤 실행합니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh
bash ubuntu-setup.sh --help | grep SUDO_PASSWORD      # 결과가 없으면 멈춥니다. 설정 파일을 읽지 못하는 버전입니다
ASTROCTL_LANG=ko bash ubuntu-setup.sh --yes
```

설치 스크립트는 `~/.astroneer/.env`를 스스로 읽습니다. `--yes`는 비어 있는 값에 기본값을 쓰며 암호의 기본값은 **암호 없음**입니다. 그러니 실행하기 전에 사용자와 설정을 확인합니다.

확인: `astroctl list`와 `astroctl --json status <ID>`에서 모든 서버가 `ready`인지 봅니다. 설치 스크립트의 마지막에는 서버 주소와 외부 응답 여부가 나옵니다. 사용자에게 Steam에서 쓸 주소를 알려 주고, 마지막 확인으로 [접속](install.md#4-게임-접속)해 달라고 합니다. Playit을 쓰지 않으면 설치 스크립트는 이 컴퓨터의 포트만 확인합니다. 공유기에서 어떤 UDP 포트를 어느 주소로 포워딩해야 하는지 알려 줍니다. `SUDO_PASSWORD`를 다음 작업을 위해 남겨 둘지도 묻습니다.

### 서버 추가

문서: [다시 실행하기와 업데이트](install.md#다시-실행하기와-업데이트)

먼저 확인합니다. `astroctl list`에 서버가 나오고, `cat ~/.astroneer/setup/servers.env`에 번호, ID, 포트가 나옵니다. 0.13.0부터는 `cat ~/.astroneer/setup/network.env`에 Playit 사용 여부가 나옵니다.

게임 파일을 공유하는 서버가 있으면 [게임 파일 공유하기](cluster.md#게임-파일-공유하기)를 읽고 조회만 합니다. 업데이트나 서버 추가 전에 운영자가 중지된 서버의 원래 템플릿을 복원하고 `--no-start`로 설치 스크립트를 실행한 뒤 빌드를 다시 선택하도록 안내합니다.

| 설정 | 사용자에게 할 질문 | 쓸 수 있는 값 | 기본값 |
| --- | --- | --- | --- |
| `SERVER_COUNT` | 몇 대를 추가할까요? | 기존 서버까지 모두 더한 수 | 1대 추가 |
| `SERVER_<번호>_ID`, `_NAME`, `_PASSWORD`, `_OWNER`, `_MAX_PLAYERS` | 설치할 때와 같은 질문을 새 서버에 대해서만 합니다. | 위의 표와 같음 | 위의 표와 같음 |
| `SERVER_<번호>_NODE` | 노드가 여러 대일 때만: 어느 컴퓨터에서 실행할까요? | `kubectl get nodes`에 나오는 이름 | 첫 번째 노드 |
| Playit 포트 | Playit을 쓸 때만: 새 서버마다 쓸 빈 UDP 포트가 있나요? 쓰지 않으면 공유기에서 포트를 하나 더 포워딩해야 합니다. | 있어야 합니다. 없으면 터널부터 추가합니다. | |
| 그 밖의 값 | [실행할 때마다 필요한 설정](#작업별로-필요한-정보) 중 빠진 것만 | 해당 표 참고 | |

기존 서버의 번호와 ID는 바꾸지 않습니다. 다른 것이 함께 업데이트되지 않도록 설치된 버전과 같은 스크립트를 씁니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/download/astroctl-v$(astroctl --version)/ubuntu-setup.sh
ASTROCTL_LANG=ko bash ubuntu-setup.sh --yes
```

이미 있는 것은 건너뜁니다. 접속이 잠시 끊길 수 있으니 접속자가 있으면 먼저 묻습니다. 중지해 둔 서버도 함께 시작합니다. 계속 꺼 두려면 `--no-start`를 붙이고 새 서버만 `astroctl start <ID> --wait --timeout 1500`으로 시작합니다.

### 업데이트

조회 요청이면 `astroctl --json updates --context <컨텍스트>`로 버전, 릴리스 링크, 알 수 없거나 조회하지 못한 항목을 알려 줍니다. [업데이트 확인](astroctl.md#업데이트-확인)을 참고합니다. CLI만 업데이트할 때는 [CLI만 설치하기](astroctl.md#cli만-설치하기)를 따르고 `astroctl init`으로 스킬을 갱신합니다.

서비스를 업데이트하려면 이미지 다이제스트를 설치 스크립트와 대조하고 점검 시간을 정합니다. [다시 실행하기와 업데이트](install.md#다시-실행하기와-업데이트)를 참고합니다.

게임 파일을 공유하는 서버가 있으면 [게임 파일 공유하기](cluster.md#게임-파일-공유하기)를 읽고 조회만 합니다. 업데이트나 서버 추가 전에 운영자가 중지된 서버의 원래 템플릿을 복원하고 `--no-start`로 설치 스크립트를 실행한 뒤 빌드를 다시 선택하도록 안내합니다.

| 정보 | 사용자에게 할 질문 | 기본값 |
| --- | --- | --- |
| 시간 | 지금 서버를 최대 30분 동안 꺼도 되나요? | 필수 |
| 서버 | 모든 서버를 새 버전으로 바꿀까요? | 모두 |
| 게임 이미지 | 설치 스크립트가 새 이미지를 알려 줄 때만: 게임 이미지도 바꿀까요? [게임 이미지 교체](operate.md#게임-이미지-교체)를 봅니다. | 아니요 |

먼저 모든 월드를 백업하고 서버를 중지합니다. 그다음 설치할 때와 같은 방법으로 최신 설치 스크립트를 받아 실행합니다.

### 시작, 중지, 저장, 백업, 복원

문서: [기본 명령](operate.md#기본-명령), [월드 백업과 복원](operate.md#월드-백업과-복원)

| 정보 | 사용자에게 할 질문 | 확인 방법 |
| --- | --- | --- |
| 서버 | 어느 서버인가요? | `astroctl list`. 한 대뿐이면 묻지 않습니다. |
| 접속자 | 접속자가 있습니다. 접속을 끊어도 되나요? | `astroctl players <ID>` |
| 복원할 백업 | 어느 백업인가요? 날짜와 저장 목록을 보여 줍니다. | `ls ~/.astroneer/backup`, 그다음 `--apply` 없이 `astroctl restore` |

### 플레이어와 관리자

문서: [관리자 등록](operate.md#관리자-등록), [게임 명령](astroctl.md#게임-명령)

| 하려는 일 | 사용자에게 할 질문 | 명령 |
| --- | --- | --- |
| 관리자 등록 | Steam 프로필의 URL이나 17자리 번호. 표시 이름으로는 할 수 없습니다. 서버를 다시 시작해도 되나요? | `astroctl admin <ID> <프로필> --context <컨텍스트>`, 그다음 `--apply` 추가 |
| 관리자 해제 | 위와 같음 | 위의 명령에 `--remove` 추가 |
| 정한 사람만 접속 | 소유자를 포함해 접속할 모든 사람이 게임에서 쓰는 이름 | 사람마다 `astroctl category <ID> <이름> whitelisted --wait`, 그다음 `astroctl whitelist <ID> on --wait` |
| 접속자 내보내기 | 누구인가요? 이름을 보여 줍니다. | `astroctl kick <ID> <플레이어 ID> --wait` |
| 차단 | 누구인가요? 이름으로 차단하므로 같은 이름을 쓰는 다른 사람도 막힐 수 있습니다. | `astroctl category <ID> <이름> blacklisted --wait` |

### 게임 설정

문서: [서버 설정](settings.md)

서버, 바꿀 항목, 새 값, 몇 분 동안 중지해도 되는지를 묻습니다. 여기서도 암호는 비밀입니다. 사용자가 게임의 **Server Admin** 메뉴나 서버의 설정 파일에 직접 입력합니다.

### 노드와 저장소

문서: [노드와 저장소](cluster.md). 노드 추가와 제거, Longhorn과 OpenEBS 설치, 월드 이동에 필요한 질문과 명령이 있습니다.

다운로드가 반복되면 Pod UID, 컨테이너 재시작 횟수, 볼륨 마운트, 시작 로그를 읽기 전용으로 확인합니다. Pod 이름이 같아도 UID가 바뀌었다면 새 Pod입니다. [파일이 저장되는 위치](cluster.md#저장소-고르기)를 설명하고 배포 설정이나 저장소를 바꾸기 전에 승인을 받습니다.

[게임 파일 공유하기](cluster.md#게임-파일-공유하기)는 읽기 전용 확인과 안내만 합니다. 서버 ID, 저장소, 게임 버전과 Steam 매니페스트를 확인하고 중지 시간과 복구 방법을 설명합니다. 스크립트 실행과 배포 변경은 운영자가 직접 합니다.

### 서버 한 대 삭제

`astroneer-manage` 스킬로 [서버 한 대 삭제](astroctl.md#서버-한-대-삭제)를 따릅니다. 미리 보기에 나온 정확한 ID, 컨텍스트, PVC, 볼륨과 백업 위치를 보여 줍니다. 모든 서버에 접속자가 없고 전체 API와 릴레이를 중지할 수 있는 시간을 정합니다.

별도로 백업하고 복원 미리 보기로 저장 파일을 확인한 뒤 해당 서버와 월드 삭제에 대한 명시적인 승인을 받습니다. 미리 보기를 반복해 같은 대상인지 확인하고 삭제 명령을 실행합니다. 게임이 중지된 뒤 새 백업이 만들어지고 검증됩니다. 최종 백업 파일과 SHA-256을 알려 주고 다른 서버를 확인합니다. 중단되면 백업과 잠금을 보존하고 같은 페이지의 복구 안내를 운영자에게 전달합니다.

### 모두 삭제

문서: [삭제](install.md#삭제)

먼저 확인합니다. `astroctl list`, 서버마다 `astroctl players <ID>`, `kubectl get nodes`, `kubectl get namespaces`를 실행합니다.

| 설정 | 사용자에게 할 질문 | 쓸 수 있는 값 | 기본값 |
| --- | --- | --- | --- |
| 승인 | 모든 서버의 월드까지 전부 삭제합니다. 정말 삭제할까요? | 필수. 목록을 본 뒤의 분명한 동의 | |
| `BACKUP` | 먼저 월드를 백업할까요? | `yes` 또는 `no`. `no`면 월드가 사라집니다. | `yes` |
| `REMOVE_NODE` | Node.js도 삭제할까요? 다른 프로그램이 쓸 수 있습니다. | `yes` 또는 `no` | `no` |
| `NODE2_DISTRO` | WSL에서 노드가 2대일 때만: 노드 2도 삭제할까요? | 배포판 이름. 비우면 남깁니다. | 남김 |

그 전에 [직접 추가한 노드](cluster.md#노드-제거)와 [다른 저장소](cluster.md#저장소-제거)를 제거합니다. 남아 있으면 삭제 스크립트가 시작하지 않습니다. WSL의 노드 2는 다릅니다. `bash` 앞에 `NODE2_DISTRO=<이름>`을 적으면 스크립트가 함께 삭제합니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-uninstall.sh
ASTROCTL_LANG=ko BACKUP=yes REMOVE_NODE=no bash ubuntu-uninstall.sh --yes
```

백업 파일의 위치, 키가 든 `~/.astroneer/.env`가 남아 있다는 것, Playit 계정의 에이전트와 터널은 그대로라는 것을 사용자에게 알립니다. Playit을 쓰지 않았다면 공유기의 포트 포워딩을 지우라고 알립니다.
