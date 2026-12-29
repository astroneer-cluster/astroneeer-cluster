# 문제 해결

[English](../en/troubleshooting.md) · 한국어 · [日本語](../ja/troubleshooting.md)

예시의 `factory`는 서버의 관리용 ID로, `$ctx`는 컨텍스트로 바꿉니다. 컨텍스트는 WSL에서 `astro-wsl`, 직접 설치한 Ubuntu에서 `astroneer`입니다.

## 설치할 때

| 메시지 또는 증상 | 조치 |
| --- | --- |
| `K3s가 쓸 포트를 다른 프로그램이나 WSL 배포판이 사용 중입니다` | 표시된 포트를 쓰는 프로그램을 끕니다. 다른 WSL 배포판의 K3s는 그 배포판에서 `sudo k3s-killall.sh`로 내립니다. |
| `에이전트에 UDP 터널이 없습니다` | 입력한 키의 에이전트에 터널이 연결되어 있는지 확인합니다. |
| `... 터널의 Local port(...)를 공개 포트(...)와 같게 바꾸세요` | Playit 터널의 Local port를 고칩니다. |
| `UDP 포트가 하나씩, 모두 ...개 필요하지만` | UDP 터널의 Port count를 늘리거나 터널을 더 만듭니다. 서버를 1대만 설치하는데 설정 파일에 `SERVER_2_`나 `SECOND_` 값이 있으면 `SERVER_COUNT=1`을 넣습니다. |
| `삭제하거나 종료한 WSL 배포판의 K3s 네트워크가 남아 있습니다`, `HTTPS 준비 시간이 초과됐습니다` | PowerShell에서 `wsl.exe --shutdown`을 실행한 뒤 설치 스크립트를 다시 실행합니다. 실행 중인 배포판이 모두 꺼집니다. |
| `이미 설치한 ... 서버가 입력에서 빠졌습니다` | 이미 설치한 모든 서버의 수와 관리용 ID를 입력합니다. |
| `노드 2가 연결된 클러스터입니다` | `NODE2_DISTRO`와 `PLAYIT_KEY_2`를 입력합니다. |
| `실행 중인 ... 서버의 주소가` 터널 또는 새 주소와 다릅니다 | `astroctl stop <ID> --wait`로 중지한 뒤 다시 실행합니다. |
| `두 배포판의 호스트 이름이 같습니다` | [1단계](install.md#wsl)의 `hostname`을 서로 다르게 지정합니다. |
| `... 시작에 실패했습니다` | 첫 다운로드에 15분이 넘게 걸릴 수 있고, 다운로드는 계속됩니다. 몇 분 뒤 설치 스크립트를 다시 실행하세요. 나머지 서버를 시작하고 자동 시작도 등록합니다. |

## 외부에서 응답이 없을 때

설치 결과에 `외부 응답 없음`이 나오거나 Steam에서 서버가 보이지 않을 때 순서대로 확인합니다. Playit을 쓰지 않으면 2번과 3번은 건너뛰고, 공유기가 서버의 UDP 포트를 이 컴퓨터로 포워딩하는지와 `PublicIP`가 지금의 공인 주소인지 확인하세요.

1. `astroctl --json status factory`를 실행합니다. 서버가 중지되어 있거나 시작 중이면 `HTTP 503`이 나올 수 있습니다. 직접 중지한 서버를 다시 열려면 `astroctl start factory --wait --timeout 1500`을 실행하세요. `local.state`가 `ready`로 바뀐 뒤 Steam에서 다시 접속하세요.
2. Playit 방화벽이 접속할 PC의 공인 IP를 허용하는지 확인합니다. 공인 IP는 그 PC에서 `curl -4 https://api.ipify.org`로 확인합니다. 가장 흔한 원인입니다. 설치 스크립트의 확인에는 서버 컴퓨터의 공인 IP도 필요합니다.
3. Playit 에이전트의 로그를 봅니다.

   ```sh
   kubectl --context $ctx -n astro-router logs deploy/playit-agent --tail=20
   ```

   | 로그 | 뜻 |
   | --- | --- |
   | `playit connected` | 에이전트는 정상입니다. 방화벽과 터널 설정을 확인하세요. |
   | `tunnel_count=0` | 입력한 키와 다른 에이전트에 터널을 만들었습니다. |
   | IPv6 `Network unreachable`, 시작 직후의 `SessionNotSetup` | `playit connected`가 함께 나오면 무시해도 됩니다. |

   에이전트가 `ContainerCreating`에서 멈추면 키가 등록되지 않은 것입니다. 설치 스크립트를 다시 실행하세요.
4. PC의 방화벽과 VPN이 UDP를 막지 않는지 확인합니다.
5. 서버와 게임의 버전이 같은지 확인합니다. 서버 버전은 `astroctl --json status factory`의 `build`에 나옵니다.

## 서버가 꺼지거나 켜지지 않을 때

| 증상 | 조치 |
| --- | --- |
| WSL 창을 닫은 뒤 서버가 꺼짐 | [WSL을 계속 켜 두기](operate.md#wsl을-계속-켜-두기)를 따릅니다. |
| `wsl.exe --shutdown` 뒤에 서버가 꺼져 있음 | PowerShell에서 `Get-ScheduledTask -TaskName 'Astroneer WSL *' \| Start-ScheduledTask`를 실행합니다. 게임이 다시 켜질 때까지 몇 분이 걸립니다. |
| 시작할 때 `startup_timeout` | 게임 파일을 내려받는 데 15분이 넘게 걸린 경우입니다. 다운로드는 계속됩니다. 몇 분 뒤 `astroctl start factory --wait --timeout 1500`을 다시 실행하세요. |
| 게임 이미지를 바꾼 뒤 켜지지 않음 | astroctl 0.9.0 이하로 바꿨는지 확인합니다. 업데이트한 뒤 [교체 순서](operate.md#게임-이미지-교체)를 다시 따릅니다. |
| Pod가 `Error`이고 `stage-stop` 로그에 `cp: cannot create regular file '/hook/deno'` | astroctl 0.2.0 이하의 배포 파일로 직접 만든 클러스터에서 나옵니다. [고치는 방법](https://github.com/astroneer-cluster/astroneeer-cluster/blob/main/docs/guides/wsl-single-node.ko.md#wsl-재시작-후-게임-pod가-error일-때)을 따릅니다. 월드는 유지됩니다. |

게임의 로그는 다음 명령으로 봅니다.

```sh
kubectl --context $ctx -n astro-servers logs factory-0 -c game --tail=50
```

## astroctl 오류

| 오류 | 뜻과 조치 |
| --- | --- |
| `Unable to read /etc/rancher/k3s/k3s.yaml`, `컨텍스트와 권한을 확인하세요` | `kubectl`이 설정을 찾지 못했습니다. 새 터미널을 열거나 `export KUBECONFIG=$HOME/.kube/config`를 실행합니다. 그래도 나오면 `astroctl list`에서 서버 ID를 확인합니다. |
| `HTTP 401` | 토큰이 틀렸거나 교체됐습니다. 토큰 파일을 확인하고 다시 로그인합니다. |
| `HTTP 403` | 이 서버에 대한 권한이 없습니다. |
| `HTTP 404` | 서버 ID나 작업 ID가 틀렸습니다. |
| `HTTP 409` | 다른 작업이 진행 중이거나 서버가 아직 준비되지 않았습니다. 잠시 뒤 다시 시도합니다. |
| `HTTP 503` | 서버가 중지되어 있거나 시작 중입니다. 중지된 서버의 `status`는 항상 이 오류를 반환합니다. |
| 인증서 또는 HTTPS 연결 오류 | 주소, `--ca` 파일, 컴퓨터의 시각을 확인합니다. 인증서 만료일은 `openssl x509 -enddate -noout -in ~/.astroneer/pki/ingress.crt`로 확인합니다. 만료됐다면 설치 명령을 다시 실행하세요. astroctl 0.11.0 이상이 인증서를 갱신합니다. 다른 컴퓨터에서 `ingress-ca.crt` 사본을 쓰고 있다면 그 뒤에 다시 복사하세요. |

해결되지 않으면 [이슈](https://github.com/astroneer-cluster/astroneeer-cluster/issues)에 astroctl 버전, 실행한 명령, 오류 메시지를 적어 주세요. 키, 암호, 토큰은 지우고 올리세요.
