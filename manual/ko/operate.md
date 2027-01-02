# 운영

[English](../en/operate.md) · 한국어 · [日本語](../ja/operate.md)

[설치](install.md)가 끝난 서버를 관리하는 방법입니다. 새 터미널을 열고 실행하세요. 예시의 `factory`는 설치할 때 정한 관리용 ID로 바꿉니다.

`--context`가 필요한 명령에는 클러스터 이름을 넣습니다. 설치 스크립트가 만든 이름은 다음과 같습니다.

```sh
export ASTROCTL_LANG=ko
ctx=astro-wsl      # 직접 설치한 Ubuntu에서는 astroneer
```

## 기본 명령

```sh
astroctl list                                     # 서버 목록
astroctl status factory                           # 상태
astroctl players factory                          # 접속자
astroctl save factory --wait                      # 저장
astroctl stop factory --wait                      # 중지
astroctl start factory --wait --timeout 1500      # 시작
```

마지막 플레이어가 나가도 서버는 계속 실행됩니다. 중지된 서버는 접속을 시도해도 켜지지 않습니다. 서버를 시작하거나 중지하려면 `operate` 권한이 있는 계정으로 [로그인](astroctl.md#로그인)한 뒤 위 명령을 사용하세요. `always_on` 설정에서도 `stop`으로 중지한 서버는 자동 복구로 다시 켜지지 않습니다.

- 중지하기 전에 접속자가 없는지 확인하세요. 중지할 때 월드를 한 번 더 저장합니다.
- 기본 설정에서는 서버를 중지한 뒤 시작하면 새 Pod가 게임 파일을 다시 받습니다. [월드는 전용 볼륨에 남습니다](cluster.md#저장소-고르기). 빌드마다 한 번만 받고 로컬 SSD에서 읽으려면 [게임 파일 공유하기](cluster.md#게임-파일-공유하기)를 참고하세요.
- 접속자가 있을 때 `average_fps`는 약 30, 없을 때는 약 3입니다. 접속자가 없을 때 낮은 값은 장애가 아닙니다.
- `save`가 `unknown · save_could_be_automatic`과 종료 코드 1을 반환할 수 있습니다. 새 저장 파일은 생겼지만 자동 저장과 구분할 수 없다는 뜻입니다. `astroctl --json saves factory`의 `date`가 명령을 실행한 시각 이후인지 확인하세요. 이 시각은 UTC입니다.

접속자 내보내기, 화이트리스트, 월드 전환은 [astroctl 명령어](astroctl.md#게임-명령)에 있습니다. 서버와 월드를 삭제하려면 [서버 한 대 삭제](astroctl.md#서버-한-대-삭제)에서 먼저 계획을 확인하세요.

## 업데이트 확인

```sh
astroctl updates --context "$ctx"
```

[조회 결과](astroctl.md#업데이트-확인)를 확인하고 서비스를 업데이트할 때는 점검 시간에 [설치 스크립트를 다시 실행](install.md#다시-실행하기와-업데이트)하세요. 이번 설치 스크립트는 컨트롤러와 릴레이에 [astro-router v0.4.0](https://github.com/astroneer-cluster/astro-router/releases/tag/v0.4.0)를, 게임 상태 확인에 [astro-checker v0.3.0](https://github.com/astroneer-cluster/astro-checker/releases/tag/v0.3.0)을 사용합니다. 업데이트 뒤 같은 명령으로 버전을 확인하세요.

`ghcr.io/astroneer-cluster/astro-router@sha256:5b6372dbcb90da483dff7321945bca293700348ff89adfe917960982cc94055c`

`ghcr.io/astroneer-cluster/astro-checker@sha256:67ccfe3903904d111a91596b3a4dab2668f088aa2c66a649cc8c9a3afb9c67ff`

## 월드 백업과 복원

```sh
astroctl backup factory --context $ctx
ls ~/.astroneer/backup
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<파일 이름>            # 복원할 내용 확인
astroctl restore factory --context $ctx --file ~/.astroneer/backup/<파일 이름> --apply    # 복원
```

`backup`은 월드를 `factory-20261225-150405.tar.gz` 같은 파일 하나로 저장합니다. 게임을 멈추지 않으며 접속자가 있어도 됩니다. 실행 중인 서버는 먼저 저장하고, 저장을 확인하지 못하면 백업을 만들지 않습니다. 마지막 저장을 그대로 백업하려면 `--no-save`, 다른 곳에 저장하려면 `--file`을 지정하세요.

> 백업 파일에는 서버 비밀번호가 들어 있으니 공유하지 마세요. PC 고장에 대비해 다른 컴퓨터에도 복사해 두세요.

`backup`, `restore`, `admin` 실행 중에 Ctrl+C를 누르면 정리가 끝날 때까지 기다리세요. Ctrl+C를 한 번 더 누르면 즉시 종료합니다. 보조 Pod가 남아 있어도 한 시간 안에 멈춥니다. 같은 월드에서 다시 시도하려면 이 Pod가 멈출 때까지 기다리세요.

`restore`는 `--apply`가 없으면 백업에 든 저장 목록과 진행 순서만 보여 줍니다. `--apply`를 추가하면 다음 순서로 복원합니다.

1. 접속자가 있거나 접속자를 확인할 수 없으면 멈춥니다. 게임이 응답하지 않으면 먼저 `astroctl stop factory --wait`로 중지하세요.
2. 실행 중인 서버를 중지합니다.
3. 현재 월드를 `factory-before-restore-<날짜>-<시각>.tar.gz`로 백업합니다.
4. 저장된 게임을 백업의 것으로 교체합니다. 서버 이름과 비밀번호 같은 설정은 현재 값을 유지합니다.
5. 실행 중이던 서버를 다시 시작하고, 복원한 저장이 활성 상태인지 확인합니다. 중지된 서버는 중지된 상태로 둡니다.

교체하기 전에 실패하거나 Ctrl+C를 누르면 월드는 그대로입니다. 오류 메시지에는 월드가 바뀌었는지와 서버의 현재 상태가 나옵니다. 잘못 복원했다면 3번에서 만든 파일로 다시 복원하세요.

astroctl 0.11.0 이상에는 `--with-settings` 옵션이 있습니다. 서버 이름, 암호, 관리자 같은 서버 설정도 백업의 것으로 바꿉니다. 새로 설치한 뒤에 되돌리거나 [월드를 옮길](cluster.md#월드-옮기기) 때 쓰세요.

삭제 스크립트가 만든 `worlds-*.tar.gz`도 사용할 수 있습니다. 다른 서버의 월드를 가져오려면 `--from`에 백업에 든 서버 ID를 지정합니다.

## 관리자 등록

Steam 프로필의 URL이나 17자리 번호로 게임의 관리자를 등록합니다. 표시 이름은 다른 사람과 겹칠 수 있어 받지 않습니다.

```sh
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context $ctx            # 진행 순서 확인
astroctl admin factory https://steamcommunity.com/profiles/<번호> --context $ctx --apply    # 등록
```

서버를 중지했다가 다시 시작하므로 몇 분 동안 접속할 수 없습니다. 접속자가 있으면 실행하지 않습니다. 등록한 사람이 접속한 뒤 게임 메뉴에 **Server Admin**이 보이는지 확인하세요. 명령은 성공했는데 메뉴가 보이지 않으면 [이슈](https://github.com/astroneer-cluster/astroneeer-cluster/issues)로 알려 주세요.

해제하려면 `--remove --apply`를 추가합니다. 화이트리스트를 켠 서버에서는 해제된 사람이 접속도 할 수 없게 됩니다. 소유자와 차단된 사람은 바꾸지 않습니다.

## 게임 설정 바꾸기

설치 스크립트는 새 월드를 만들 때만 게임 설정을 기록합니다. 이후에는 게임의 **Server Admin** 메뉴나 설정 파일에서 바꿉니다. [서버 설정](settings.md)에 방법과 항목이 있습니다.

## 게임 이미지 교체

astroctl 0.19.0 설치 스크립트로 새로 만드는 정적 서버는 Wine 11.23을 포함한 `ghcr.io/astroneer-cluster/astroneer-game-server` v0.1.2를 씁니다. 다시 실행해도 기존 서버의 이미지는 유지됩니다. API로 만든 서버의 이미지 정책도 그대로입니다. 0.9.0 이하의 스크립트로 만든 서버는 이전 이미지(`ghcr.io/birdhimself/astroneer-server`)를 계속 쓰며, 설치 스크립트를 다시 실행하면 교체 명령을 알려 줍니다. 월드와 서버 설정은 이미지 밖에 있어서 교체해도 유지됩니다.

게임 파일을 공유하는 서버는 v0.1.0을 유지하고 아래 이미지 교체 절차를 건너뛰세요. Steam 빌드를 바꾸거나 이전 버전으로 되돌리려면 [게임 파일 공유하기](cluster.md#게임-파일-공유하기)에서 버전을 선택하세요.

**astroctl 0.10.0 이상이 필요합니다.** `astroctl --version`으로 먼저 확인하세요. 이전 버전은 이미지만 바꾸고 시작 명령을 고치지 않아서 게임이 켜지지 않습니다.

```sh
astroctl players factory
astroctl backup factory --context $ctx
astroctl stop factory --wait
astroctl cluster upgrade factory --context $ctx --image ghcr.io/astroneer-cluster/astroneer-game-server@sha256:6fd7a28809de322fe7af9282c64e62dd8d39cd1ffafff64c179aa6d5c8324fce
```

마지막 명령은 미리보기입니다. 다음 순서로 마무리합니다.

1. `previous`에 나온 이미지를 적어 둡니다. 되돌릴 때 필요합니다.
2. 같은 명령에 `--apply`를 붙여 실행합니다.
3. `astroctl start factory --wait --timeout 1500`으로 시작합니다.

게임 파일을 다시 내려받으므로 회선에 따라 20분 넘게 걸릴 수 있습니다. 15분이 지나 `startup_timeout`이 나와도 다운로드는 계속됩니다. 게임이 켜진 뒤 시작 명령을 한 번 더 실행하면 됩니다.

되돌리려면 서버를 중지하고 `--image`에 적어 둔 이전 이미지를 넣어 같은 방법으로 실행하세요. 0.9.0 이하의 설치 스크립트를 다시 쓰려면 먼저 이전 이미지로 되돌려야 합니다.

## 랙 진단

게임이 실행되는 컴퓨터에서 실행합니다. 약 10초 동안 상태만 읽고 아무것도 바꾸지 않습니다.

```sh
astroctl doctor --context $ctx --performance factory --profile-fps
```

| 항목 | 경고하는 경우 |
| --- | --- |
| 서버 틱 | 접속 중 FPS 25 미만, 가장 바쁜 게임 스레드 80% 이상, CPU 제한이나 메모리 부족 종료 발생, 자원 요청량 없음 |
| 서버 내부 경로 | 게임, 릴레이, Playit 에이전트에서 UDP 오류 증가 |
| 외부 지연 | ping 응답 유실, 게이트웨이까지 20ms 초과, 1.1.1.1까지 100ms 초과 |
| 호스트 발열 | CPU가 열 때문에 느려지거나 온도가 임계값의 90%에 도달 |

- 기본 설치에는 자원 요청량이 없어서 접속자가 없어도 서버 틱이 `주의`로 나옵니다. 랙을 찾을 때는 `thread_percent`, `throttled`, `oom_kill`을 보세요. 요청량은 [아래](#게임의-자원-요청량)에서 정할 수 있습니다.
- `--tunnel <IPv4>`를 추가하면 Playit 터널 주소까지의 지연도 측정합니다. ping과 실제 게임 UDP의 경로는 다를 수 있습니다.
- 로그인, 권한, 센서가 없으면 일부 항목이 `일부만 측정`이나 `측정 불가`로 나옵니다.
- 아무것도 측정하지 못했을 때만 종료 코드가 1입니다.

`astroctl --json status factory`의 `fps_history`에는 접속자가 있던 최근 한 시간의 최저 FPS와 평균이 있습니다. `last_saved_at`은 저장 로그를 따로 연결했을 때만 나오며 기본 설치에서는 비어 있습니다.

## 게임의 자원 요청량

컴퓨터의 메모리나 CPU가 부족할 때 게임을 우선하도록 요청량을 정할 수 있습니다. 서버를 중지한 뒤 실행하세요. `--image`에는 지금 쓰는 이미지를 넣습니다.

```sh
astroctl cluster upgrade factory --context $ctx --image <현재 이미지@sha256:...> --game-cpu 500m --game-memory 1Gi
```

미리보기를 확인하고 `--apply`를 붙입니다. 이 옵션은 한도를 추가하지 않습니다. 요청량이 컴퓨터의 남은 용량보다 크면 게임이 시작되지 않습니다.

## Playit 키 바꾸기

Playit에서 터널을 새 키의 에이전트로 먼저 옮깁니다. 공개 주소가 바뀌는 서버는 `astroctl stop <ID> --wait`로 중지합니다. `~/.astroneer/.env`에 `PLAYIT_KEY_1`이 있으면 그곳에 새 키를 입력합니다. 스크립트는 파일의 키를 쓰고 묻지 않습니다. 그다음 기존 키를 지우고 스크립트를 다시 실행합니다.

```sh
curl -fsSLO https://github.com/astroneer-cluster/astroneeer-cluster/releases/latest/download/ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router delete secret playit-agent &&
  ASTROCTL_LANG=ko bash ubuntu-setup.sh &&
  kubectl --context $ctx -n astro-router rollout restart deploy/playit-agent
```

노드 2의 키를 바꿀 때는 두 `kubectl` 명령에 `playit-agent-2`를 씁니다. 스크립트가 실패하면 실행 중인 에이전트는 다시 시작하기 전까지만 기존 키를 씁니다. 스크립트가 성공할 때까지 WSL이나 컴퓨터를 다시 시작하지 마세요.

## 다른 컴퓨터에서 관리

0.13.0부터는 서버 컴퓨터의 주소로도 관리 API에 접속할 수 있습니다. 인증서는 그 주소에서 유효하며, Playit을 쓰지 않으면 공인 주소에서도 유효합니다.

1. [CLI만 설치하기](astroctl.md#cli만-설치하기)를 따라 다른 컴퓨터에 CLI만 설치합니다.
2. `~/.astroneer/pki`의 `ingress-ca.crt`와 `operator.token`을 `scp` 같은 안전한 방법으로 복사합니다. 토큰이 있으면 누구나 서버를 켜고 끌 수 있습니다. Linux와 macOS에서는 `chmod 600 operator.token`을 실행합니다.
3. 서버 컴퓨터의 주소로 로그인합니다. 주소는 설치가 끝날 때 나옵니다.

```sh
astroctl auth login --url https://192.168.0.10 --ca ingress-ca.crt --token-file operator.token
astroctl list
```

- 주소가 바뀌면 설치 스크립트를 다시 실행하세요. 인증서를 갱신합니다.
- 내부 네트워크에서 서버 컴퓨터의 TCP 443번 포트에 접속할 수 있어야 합니다. 인터넷에서 쓸 일이 없다면 공유기에서 포워딩하지 마세요. VPN이 더 안전합니다.
- WSL에서는 같은 PC의 Windows에서만 `https://127.0.0.1`로 접속할 수 있습니다.

## WSL을 계속 켜 두기

WSL은 열린 창이 없으면 배포판을 끄고, 그러면 게임 서버도 꺼집니다. 설치할 때 자동 시작에 `yes`로 답하면 배포판을 계속 켜 두는 작업이 Windows에 등록됩니다. `no`로 답했다면 설치 스크립트를 다시 실행하고 `yes`로 답하세요.

이 작업은 Windows에 로그인할 때 시작됩니다. `wsl.exe --shutdown`을 실행한 뒤에는 PowerShell에서 직접 시작하세요.

```powershell
Get-ScheduledTask -TaskName 'Astroneer WSL *' | Start-ScheduledTask
```

`wsl.exe --shutdown`은 모든 배포판을 끕니다. 실행하기 전에 접속자가 없는지 확인하고 월드를 백업하세요.

## 코딩 어시스턴트로 관리

이 문서의 작업은 모두 Claude Code, Codex, Antigravity(`agy`)에게 맡길 수 있습니다. 설치 스크립트와 `astroctl init`이 `~/.astroneer`에 안내와 스킬을 준비합니다. 프로그램은 서버가 있는 컴퓨터에 따로 설치하세요. WSL에서는 Windows가 아니라 Ubuntu 안에 설치합니다.

```sh
cd ~/.astroneer
claude        # 또는 codex, agy
```

> 서버 상태와 접속자를 알려줘 · 월드를 백업해줘 · 접속이 안 되는 원인을 찾아줘

스킬 설명, 서버나 관리자를 추가하는 예시, 설치부터 삭제까지 맡기는 방법은 [코딩 어시스턴트](assistant.md)에 있습니다.

| 파일 | 내용 |
| --- | --- |
| `AGENTS.md`, `CLAUDE.md` | 어시스턴트가 지킬 규칙. 서버를 중지하거나 월드를 바꾸기 전에 물어보도록 안내합니다. |
| `.agents/skills`, `.claude/skills` | `astroneer-monitor`는 상태와 업데이트를 확인합니다. `astroneer-manage`는 게임 관리와 서버 한 대 삭제를 담당합니다. `astroneer-setup`은 서버 추가, 업데이트와 전체 삭제를, `astroneer-cluster`는 노드와 저장소를 담당합니다. |
| `.agents/askpass` | `sudo -A`에 암호를 전달하는 프로그램 |

승인하기 전에 어시스턴트가 실행하려는 명령을 확인하세요. astroctl을 업데이트한 뒤 `astroctl init`을 다시 실행하면 이 파일도 새 버전으로 바뀝니다. 직접 고친 파일은 그대로 둡니다. `agy`용 파일은 공식 문서에 맞췄지만 아직 직접 시험하지 않았습니다.

서버 조회와 관리에는 보통 `sudo`가 필요 없습니다. 서버 추가나 K3s 재시작처럼 `sudo`가 필요한 작업까지 맡길 때만 암호를 `~/.astroneer/.env`에 저장하세요. 다음 명령은 암호를 화면이나 셸 기록에 남기지 않습니다.

```sh
bash -c 'umask 077; f=~/.astroneer/.env; IFS= read -rsp "sudo 암호: " p; echo; [ -n "$p" ] || exit 1; touch "$f"; chmod 600 "$f"; sed -i --follow-symlinks "/^SUDO_PASSWORD=/d" "$f"; printf "\nSUDO_PASSWORD=%s\n" "$p" >> "$f"'
```

> 암호가 그대로 저장되며, 어시스턴트가 관리자 권한으로 명령을 실행할 수 있게 됩니다. 필요 없어지면 `sed -i '/^SUDO_PASSWORD=/d' ~/.astroneer/.env`로 지우세요.
