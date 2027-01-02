# astroctl 명령어

[English](../en/astroctl.md) · 한국어 · [日本語](../ja/astroctl.md)

`astroctl`은 게임 서버를 관리하는 명령입니다. 설치 스크립트로 서버를 만들었다면 이미 설치되고 로그인까지 되어 있습니다. 이 문서는 다른 컴퓨터에서 쓰는 방법과 전체 명령을 설명합니다. 기본 사용법은 [운영](operate.md)에 있습니다.

## 터미널에서 명령 선택하기

터미널에서 인자 없이 `astroctl`을 실행하면 명령 목록이 열립니다. 번호나 이름으로 작업을 선택하고, 필요한 값과 옵션을 입력한 다음 실행할 명령을 확인하세요. `>`와 `<`로 페이지를 넘기고 `0`으로 돌아갑니다. `?`는 도움말, `q`는 종료입니다. 한 작업이 끝나면 셸로 돌아갑니다.

명령을 직접 입력해도 현재 작업과 경과 시간이 표시됩니다. 시작이나 중지의 진행 상태를 끝까지 보려면 `--wait`를 붙이세요. 메뉴에서는 기본으로 선택됩니다. 출력이 리디렉션되거나 `--json`을 사용하면 대화형 화면이 생략됩니다.

스크립트에서 JSON을 읽을 때는 `--json`을 지정하세요. 이 옵션이 없으면 출력을 파일로 보내도 읽기 쉬운 형식으로 표시합니다. 저장 요청이 대기 중이면 작업 ID와 완료까지 확인할 명령을 보여 줍니다.

## CLI만 설치하기

Node.js 22.14 이상이 필요합니다.

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init`은 설정 폴더를 만들고 [코딩 어시스턴트용 파일](operate.md#코딩-어시스턴트로-관리)을 준비합니다. 폴더는 `--home`, `ASTRONEER_HOME`, `~/.astroneer` 순으로 정합니다. 업데이트할 때도 같은 명령을 다시 실행하세요. 설치 스크립트로 만든 서버에서는 `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init`을 씁니다.

npm은 CLI와 동봉된 도구를 업데이트합니다. 설치한 사용자 계정으로 같은 설정 폴더에서 `astroctl init`을 실행하면 어시스턴트 지침과 스킬이 갱신됩니다. 직접 수정해 유지된 파일은 변경 내용을 수동으로 합치고 새 어시스턴트 세션을 시작하세요. 기존 서버에 적용하려면 [게임 파일 공유하기](cluster.md#게임-파일-공유하기)를 따르세요.

도움말과 결과, 오류 메시지의 언어를 고르려면 설치 폴더의 비공개 `.env` 파일에서 `ASTROCTL_LANG` 값을 `ko`, `en`, `ja` 중 하나로 설정하세요. 설치 폴더는 `--home`, `ASTRONEER_HOME`, `~/.astroneer` 순으로 결정합니다. CLI는 심볼릭 링크를 건너뛰고 언어 설정만 읽습니다. 값을 비워 두면 시스템 언어를 따르며 그 밖의 언어에서는 영어로 표시합니다.

현재 셸에서 파일보다 우선할 언어를 지정하려면 다음 명령을 실행하세요.

```sh
export ASTROCTL_LANG=ko      # en, ko, ja
```

## 업데이트 확인

`astroctl updates`는 설치된 CLI와 npm의 최신 안정 버전을 비교합니다. `--context`를 붙이면 K3s에 설정된 이미지와 프로젝트에서 검토한 릴리스 목록을 비교합니다. API, 컨트롤러, 릴레이를 각각 확인하고 중지된 서버를 포함해 서버별로 체커와 게임 이미지도 확인합니다.

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

WSL에서는 `astro-wsl`을 사용하세요. 터미널에서 `astroctl cluster status --context astroneer`를 실행해도 업데이트 안내가 나옵니다. 이때 공개 릴리스 정보를 최대 6시간 동안 저장해 사용합니다. 바로 다시 확인하려면 `astroctl updates`에 컨텍스트를 지정하세요. 조회만으로 업데이트가 설치되지는 않습니다.

JSON에서 `available`은 새 버전이 있다는 뜻이고, `installed`는 현재 설치된 버전이 최신이거나 더 높다는 뜻입니다. `unknown`은 버전을 직접 확인하세요. `unavailable`이 나오거나 `errors`에 오류가 있으면 네트워크 연결과 Kubernetes 권한을 확인하고 다시 실행하세요.

CLI는 [CLI만 설치하기](#cli만-설치하기)를 따르세요. 서비스 이미지는 릴리스 링크를 열어 다이제스트가 [설치 스크립트](install.md#다시-실행하기와-업데이트)에 반영됐는지 확인한 뒤 스크립트를 다시 실행하세요. [게임 이미지 교체](operate.md#게임-이미지-교체)는 별도로 진행합니다.

## 로그인

관리 API의 HTTPS 주소와 서버 관리자가 준 토큰 파일이 필요합니다. 사설 인증서를 쓰면 CA 인증서도 받으세요. 게임을 관리하는 데 Kubernetes 권한은 필요하지 않습니다.

```sh
chmod 600 /secure/operator
astroctl auth login --url https://astro.example.test --token-file /secure/operator --ca /secure/ingress-ca.crt
astroctl auth status
astroctl list
```

- 주소에는 `https://호스트명`과 필요한 경우 포트만 입력합니다. `/api`는 붙이지 않습니다.
- 로그인 정보에는 주소와 파일 경로만 저장됩니다. 토큰 값을 명령에 직접 적지 마세요.
- 설치 스크립트로 만든 토큰과 인증서는 `~/.astroneer/pki`에 있습니다. 관리 API는 설치한 컴퓨터의 443번 포트에서 받으므로, 다른 컴퓨터에서 쓰려면 그 포트에 접속할 수 있고 호스트 이름이 그 컴퓨터를 가리켜야 합니다. 0.13.0부터는 그 컴퓨터의 주소로도 접속할 수 있습니다. [다른 컴퓨터에서 관리](operate.md#다른-컴퓨터에서-관리)를 참고하세요.
- `astroctl auth logout`은 이 컴퓨터의 로그인 정보만 지웁니다. 토큰을 폐기하지는 않습니다.

| 권한 | 할 수 있는 일 |
| --- | --- |
| `view` | 상태, 접속자, 저장 목록 조회 |
| `operate` | 조회와 시작, 중지, 게임 명령 |
| `servers:create` | 새 서버 등록. 동적 생성을 켠 사이트에서만 동작하며 기본 설치에서는 꺼져 있습니다. |

## 게임 서버 한 대 추가

`astroctl create --help`에 `--context`가 있으면 클러스터를 설치한 Ubuntu 터미널에서 실행하세요. `moon`은 새 서버의 관리용 ID입니다. WSL에서는 `astroneer` 대신 `astro-wsl`을 씁니다.

```sh
astroctl create moon --context astroneer
```

릴레이가 재시작되면 접속이 잠시 끊길 수 있으니 플레이어가 없을 때 실행하세요. 새 게임 서버만 추가하고 시작합니다. 게임 파일을 공유한다면 추가 전에 [공유 설정 안내](cluster.md)를 따르세요.

1. **Playit**은 이미 설치된 에이전트에 연결한 UDP 터널의 공인 IPv4 주소와 UDP 포트를 입력하세요. 에이전트가 없다면 먼저 [Playit 설정](install.md)을 완료하세요. 빈 터널이 없다면 Playit에서 해당 에이전트에 터널을 추가하고 같은 명령을 다시 실행하세요.
2. **UPnP**는 Ubuntu를 직접 설치한 단일 노드에서 사용합니다. 초기 IP 허용 목록을 확인하고 공유기 규칙 등록에 별도로 동의하면 규칙을 등록한 뒤 결과를 확인합니다.
3. **수동 포트 포워딩**도 Ubuntu를 직접 설치한 단일 노드에서 사용합니다. 공인 IPv4 주소와 허용 목록을 확인하고 공유기에 화면에 나온 UDP 규칙을 추가하세요. 외부와 내부 포트는 같은 번호로, 대상은 표시된 LAN 주소로 지정합니다.

Steam의 **보기 → 게임 서버 → 즐겨찾기**에 표시된 주소와 포트를 추가하고 외부 네트워크에서 접속을 확인하세요. API로 동적 등록할 때는 위 권한으로 `--context` 없이 `astroctl create moon --wait`를 실행합니다.

## 게임 명령

| 하려는 일 | 명령 |
| --- | --- |
| 서버 목록, 상태, 접속자, 저장 목록 | `astroctl list`, `status factory`, `players factory`, `saves factory` |
| 시작, 중지, 재시작 | `start factory`, `stop factory`, `restart factory` |
| 저장, 다른 이름으로 저장 | `save factory`, `save factory MyWorld` |
| 접속자 내보내기 | `kick factory <플레이어 ID>`. ID는 `players`에 나옵니다. |
| 화이트리스트 켜기와 끄기 | `whitelist factory on`, `whitelist factory off` |
| 등급 바꾸기 | `category factory <이름> whitelisted`. 영문, 숫자, ASCII 기호로 된 이름만 쓸 수 있습니다. 관리자는 [`admin`](operate.md#관리자-등록)으로 등록하세요. |
| 저장된 월드 불러오기 | `world load factory MyWorld`. 접속이 끊길 수 있으니 먼저 저장하세요. |
| 새 월드 만들기 | `world create factory MyWorld`. 버전 1.47.12.0에서 게임이 종료된 적이 있으니 먼저 [백업](operate.md#월드-백업과-복원)하세요. |
| 진행 중인 작업 확인 | `operation factory <작업 ID>` |

- `--wait`는 끝날 때까지 기다립니다. 기본 제한은 600초이고 `--timeout <초>`로 바꿉니다. 시작에는 `--timeout 1500`을 권장합니다.
- 응답을 받지 못했다면 먼저 `operation`으로 확인하세요. 같은 요청을 다시 보낼 때는 처음 쓴 `--key`를 그대로 쓰면 중복 실행을 막을 수 있습니다.
- `shutdown`은 게임 프로세스만 종료하며 곧 다시 켜집니다. 서버를 중지하려면 `stop`을 쓰세요.

자동화에는 `--json`과 종료 코드를 함께 사용하세요. JSON의 필드 이름과 상태 값은 언어와 관계없이 같습니다. `findings`나 `error` 같은 설명 문장은 언어에 따라 바뀌므로 문장 내용으로 판단하지 마세요.

## 클러스터 조회와 관리

아래 명령은 `kubectl`과 kubeconfig가 필요합니다. 설치 스크립트로 만든 컨텍스트는 WSL에서 `astro-wsl`, 직접 설치한 Ubuntu에서 `astroneer`입니다.

| 하려는 일 | 명령 |
| --- | --- |
| 구조 설명 보기. 클러스터에 연결하지 않습니다. | `astroctl cluster explain` |
| 전체 상태 | `astroctl cluster status --context $ctx` |
| 네임스페이스와 포트 | `astroctl cluster namespaces --context $ctx`, `astroctl cluster ports --context $ctx` |
| 문제 점검 | `astroctl doctor --context $ctx`, `astroctl cluster verify --context $ctx` |
| [랙 진단](operate.md#랙-진단) | `astroctl doctor --context $ctx --performance factory` |
| [백업과 복원](operate.md#월드-백업과-복원), [관리자 등록](operate.md#관리자-등록) | `astroctl backup`, `astroctl restore`, `astroctl admin` |
| [게임 이미지 교체](operate.md#게임-이미지-교체) | `astroctl cluster upgrade` |
| Playit 에이전트 키 상태 | `astroctl playit status --context $ctx` |

조회 명령은 Secret의 내용을 보여 주지 않습니다. 서버나 설정을 바꾸는 명령은 먼저 계획을 보여 주고, `--apply`를 붙였을 때만 실행합니다. `astroctl backup`은 바로 실행하며, 게임을 저장하고 임시 Pod를 사용합니다.

| 네임스페이스 | 용도 |
| --- | --- |
| `astro-servers` | 서버마다 게임과 상태 확인 프로그램이 함께 실행되는 Pod, 월드 저장소 |
| `astro-router` | 관리 API, 시작과 중지를 맡는 제어기, UDP 릴레이, Playit을 쓸 때의 에이전트 |
| `kube-system` | K3s가 쓰는 DNS, Traefik, 저장소 구성 요소 |

게임의 UDP는 Playit 에이전트, 릴레이, 게임 순서로 전달됩니다. Playit을 쓰지 않으면 컴퓨터의 포트에서 릴레이로 바로 들어옵니다. 관리 요청은 443번 TCP 포트의 HTTPS로만 받습니다. 게임의 관리 포트(RCON)는 외부로 열지 않습니다.

## 서버 한 대 삭제

**전체 서버가 비는 점검 시간을 잡으세요.** 백업과 삭제 중에는 모든 서버의 관리 API, 컨트롤러, UDP 릴레이가 중지됩니다. 새 접속을 막고 설치 스크립트 실행, 자동 배포와 다른 변경을 잠시 중단하세요. 오류가 나면 운영자가 복구할 때까지 중단이 이어질 수 있습니다.

Kubernetes 운영자 권한으로 해당 설치 폴더를 사용하고 클러스터 외부에 비공개 백업 폴더를 준비하세요. 실행 중인 게임이 하나라도 있으면 같은 클러스터의 API에 로그인하세요. CLI는 인증서를 확인합니다. 접속자가 있거나 접속자 수를 확인할 수 없거나 다른 작업이 진행 중이면 삭제를 거부합니다.

- 설치 스크립트로 만든 서버는 표준 구성과 일치하는 `setup/servers.env`가 필요합니다.
- API로 만든 서버는 등록을 마쳤고 삭제를 지원하는 컨트롤러(astro-router v0.2.2)가 준비 상태여야 합니다. 이미지는 다이제스트로 고정하고 운영자가 각 컨트롤러 Pod에서 지원 여부를 검사할 수 있도록 실행 권한을 부여하세요.
- 월드 저장소는 한 노드에 고정되고 회수 정책이 `Delete`인 K3s `local-path` 볼륨이어야 합니다. Longhorn, OpenEBS, 회수 정책이 `Retain`인 볼륨은 지원하지 않습니다.

**먼저 미리 봅니다.** `factory`를 정확한 서버 ID로, `astroneer`를 해당 컨텍스트로 바꾸세요. WSL에서는 `astro-wsl`을 씁니다.

```sh
astroctl delete factory --context astroneer --preview
```

터미널에서 `--preview`를 빼면 계획을 확인한 뒤 전체 서버의 일시 중단에 동의하고 서버 ID를 직접 입력할 수 있습니다. Enter만 누르거나 ID가 다르면 취소됩니다. 승인 후에는 서버와 저장소를 다시 검사합니다. 자동화에서는 다음처럼 `--confirm` 뒤에 동일한 ID를 지정합니다.

```sh
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

게임을 중지하고 백업을 원본 월드와 대조한 뒤 저장 파일과 SHA-256을 검증합니다. 이어 서버를 삭제하고 PVC와 볼륨이 모두 사라졌는지 확인합니다. 결과에 표시된 백업 파일에는 암호가 들어 있으므로 비공개로 보관하세요. 기본 위치는 `~/.astroneer/backup`입니다. `astroctl cluster status --context astroneer`로 나머지 서버를 확인하세요.

삭제한 ID와 포트는 예약 상태로 남고 Playit 터널은 계정에, 포트 포워딩은 공유기에 남습니다. 설치 스크립트로 만든 서버를 삭제하면 `setup/servers.env`에서 새 번호를 확인하고, 다음 설치 전에 `.env`의 `SERVER_COUNT`와 서버별 설정 번호를 맞추세요. 마지막 서버를 삭제한 경우 새 서버를 설치할 때까지 릴레이가 중지됩니다.

**작업이 중단되면** 백업을 보관하고 클러스터 상태를 확인하세요. 백업 실패 시 게임이 중지 상태로 남을 수 있습니다. `astro-router`에 `astroctl-deletion` 잠금이 남았다면 운영자가 백업의 다이제스트와 기록된 리소스를 클러스터의 실제 상태와 대조한 뒤 복구해야 합니다. 재시도하려고 잠금이나 파이널라이저를 지우지 마세요.

## 직접 만든 K3s에 배포하기

이미 운영 중인 K3s에 배포하거나 구성을 바꾸려면 개발 문서를 보세요. 영어와 한국어로만 제공합니다.

- [K3s 배포 템플릿](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): `astroctl cluster install`이 준비하는 파일, 인증서, 저장소
- [개발 문서 목록](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
