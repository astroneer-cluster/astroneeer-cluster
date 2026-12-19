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

소스 워크스페이스에서는 이 레포와 `astro-checker/`, `astro-api/`, `astro-router/`가 나란히 위치합니다. 서비스별 요구사항과 구현 계약은 각 크레이트의 `docs/PRD.md`, `docs/SPEC.md`에서 관리합니다. 기존 Compose 템플릿은 워크스페이스의 `servers/_template/`에 있습니다.

추후 단일 Git 레포로 통합할 때도 세 Rust 크레이트와 `astroneeer-cluster/` 경로를 유지하는 구조입니다. 서비스별 문서와 통합 문서의 책임은 해당 경로를 기준으로 구분합니다.

현재 단계에서 `astro-checker`는 기존 Compose 구성으로 실행할 수 있습니다. `astro-api`와 `astro-router`는 Rust 프로젝트 초기 구조이며, K3s에는 네임스페이스 매니페스트와 배포 계획을 준비했습니다. 서비스 구현과 클러스터 배포는 개발 계획에 따라 진행합니다.
