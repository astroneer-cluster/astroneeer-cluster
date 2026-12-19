# astroneeer-cluster

아스트로니어 서버 운영 시스템의 통합 문서와 K3s 배포 구성을 관리하는 레포입니다.

| 문서 | 내용 |
| --- | --- |
| [통합 PRD](docs/PRD.md) | 운영 목표, 서비스 범위와 출시 기준 |
| [통합 SPEC](docs/SPEC.md) | 서비스 간 API, 인증, UDP 라우팅과 PVC 계약 |
| [K3s 구성도](docs/astroneer-k3s-architecture.html) | 단일 노드와 멀티노드 배치 |
| [멀티노드 운영 설계](docs/kubernetes-multinode.md) | 볼륨 이전과 노드 장애 복구 |
| [개발 계획](docs/astro-router-development-plan.md) | Rust 서비스별 구현 순서와 검증 |
| [K3s 배포 구성](deploy/k3s/README.md) | 매니페스트와 단일·멀티노드 오버레이 |
| [K3s 운영 스크립트 계획](scripts/k3s/README.md) | 배포, 검증, 백업 및 복원 |
| [개발 지침](AGENTS.md) | 이 레포의 작업 범위와 검증 기준 |

## 워크스페이스와 레포 경계

[orchestrator](https://github.com/astroneer-cluster/orchestrator) 워크스페이스에서는 이 레포와 [`astro-checker/`](https://github.com/astroneer-cluster/astro-checker), [`astro-api/`](https://github.com/astroneer-cluster/astro-api), [`astro-router/`](https://github.com/astroneer-cluster/astro-router)가 나란히 위치합니다. 서비스별 요구사항과 구현 계약은 각 크레이트의 `docs/PRD.md`, `docs/SPEC.md`에서 관리합니다. 기존 Compose 템플릿은 워크스페이스의 `servers/_template/`에 있습니다.

추후 단일 Git 레포로 통합할 때도 세 Rust 크레이트와 `astroneeer-cluster/` 경로를 유지하는 구조입니다. 서비스별 문서와 통합 문서의 책임은 해당 경로를 기준으로 구분합니다.

## 현재 배포 범위

`astro-checker`는 기존 Compose 구성으로 실행할 수 있습니다. `astro-api`와 `astro-router`는 Rust 프로젝트 초기 구조이며, K3s 매니페스트는 `astro-router`, `astro-servers` 네임스페이스를 제공합니다. 두 오버레이를 로컬에서 렌더링해 구성을 확인할 수 있습니다.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```
