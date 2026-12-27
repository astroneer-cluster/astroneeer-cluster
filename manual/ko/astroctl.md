# astroctl 명령어

[English](../en/astroctl.md) · 한국어 · [日本語](../ja/astroctl.md)

`astroctl`은 게임 서버를 관리하는 명령입니다. 설치 스크립트로 서버를 만들었다면 이미 설치되고 로그인까지 되어 있습니다. 이 문서는 다른 컴퓨터에서 쓰는 방법과 전체 명령을 설명합니다. 기본 사용법은 [운영](operate.md)에 있습니다.

## CLI만 설치하기

Node.js 22.14 이상이 필요합니다.

```sh
npm install -g @mirolab/astroctl
astroctl --version
astroctl init
```

`init`은 설정 폴더를 만들고 [코딩 어시스턴트용 파일](operate.md#코딩-어시스턴트로-관리)을 준비합니다. 폴더는 `--home`, `ASTRONEER_HOME`, `~/.astroneer` 순으로 정합니다. 업데이트할 때도 같은 명령을 다시 실행하세요. 설치 스크립트로 만든 서버에서는 `sudo env PATH="$PATH" npm install -g @mirolab/astroctl@latest && astroctl init`을 씁니다.

도움말과 결과는 시스템 언어에 따라 한국어, 영어, 일본어로 나오고 그 밖의 언어에서는 영어로 나옵니다. WSL은 보통 영어로 나옵니다. 언어를 고정하려면 `~/.bashrc`에 추가하세요.

```sh
export ASTROCTL_LANG=ko      # en, ko, ja
```

## 업데이트 확인

`astroctl updates`는 npm에서 CLI 최신 버전을 확인합니다. 컨텍스트를 지정하면 배포된 이미지와 검토를 마친 이미지 목록을 비교합니다. 컨트롤러와 릴레이를 따로 확인하고, 중지된 서버도 게임과 체커 이미지를 확인합니다.

```sh
astroctl updates
astroctl updates --context astroneer
astroctl --json updates --context astroneer
```

WSL 설치에서는 `astro-wsl`을 사용하세요. 알 수 없는 이미지는 직접 확인해야 합니다. 업데이트하기 전에 릴리스 안내와 설치 스크립트에 지정된 버전을 확인하세요. 터미널에서 `astroctl cluster status`를 실행해도 업데이트 안내가 나옵니다. 공개 릴리스 정보는 최대 6시간 동안 저장합니다. 검사만으로 설치 내용이 바뀌지는 않습니다.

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
- 설치 스크립트로 만든 토큰과 인증서는 `~/.astroneer/pki`에 있습니다. 관리 API는 설치한 컴퓨터의 443번 포트에서 받으므로, 다른 컴퓨터에서 쓰려면 그 포트에 접속할 수 있고 호스트 이름이 그 컴퓨터를 가리켜야 합니다.
- `astroctl auth logout`은 이 컴퓨터의 로그인 정보만 지웁니다. 토큰을 폐기하지는 않습니다.

| 권한 | 할 수 있는 일 |
| --- | --- |
| `view` | 상태, 접속자, 저장 목록 조회 |
| `operate` | 조회와 시작, 중지, 게임 명령 |
| `servers:create` | 새 서버 등록. 동적 생성을 켠 사이트에서만 동작하며 기본 설치에서는 꺼져 있습니다. |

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
| `astro-router` | 관리 API, 시작과 중지를 맡는 제어기, UDP 릴레이, Playit 에이전트 |
| `kube-system` | K3s가 쓰는 DNS, Traefik, 저장소 구성 요소 |

게임의 UDP는 Playit 에이전트, 릴레이, 게임 순서로 전달됩니다. 관리 요청은 443번 TCP 포트의 HTTPS로만 받습니다. 게임의 관리 포트(RCON)는 외부로 열지 않습니다.

## 서버 한 대 삭제

먼저 삭제 계획을 확인하세요. 서버 ID, 클러스터, 저장소, 영향을 받는 서비스를 확인합니다. 모든 서버에 접속자가 없는 점검 시간에 실행하세요. 백업과 삭제가 진행되는 동안 사이트 전체의 관리 API와 UDP 릴레이가 중지됩니다. 정리에 실패하면 운영자가 복구할 때까지 중단이 이어질 수 있습니다.

표준 설치 스크립트로 만든 서버 또는 삭제 기능을 지원하는 제어기에서 생성이 끝난 API 서버에 사용합니다. 회수 정책이 `Delete`인 K3s `local-path` 저장소만 지원합니다. 마지막 정적 서버를 삭제하면 새 서버를 설치할 때까지 릴레이는 중지 상태로 남습니다.

```sh
astroctl delete factory --context astroneer
astroctl delete factory --context astroneer --maintenance --apply --confirm factory
```

해당 게임을 중지하고 클러스터 밖에 만든 백업을 검증한 뒤 서버와 월드를 삭제합니다. 백업은 보관합니다. 삭제한 서버의 포트는 다른 서버에 자동으로 할당하지 않습니다. 점검 잠금이 기록된 뒤 삭제가 중단됐다면 백업을 보관하고 표시된 상태를 확인한 뒤 작업을 재개하세요.

## 직접 만든 K3s에 배포하기

이미 운영 중인 K3s에 배포하거나 구성을 바꾸려면 개발 문서를 보세요. 영어와 한국어로만 제공합니다.

- [K3s 배포 템플릿](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/deploy/k3s/README.md): `astroctl cluster install`이 준비하는 파일, 인증서, 저장소
- [개발 문서 목록](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/README.md)
