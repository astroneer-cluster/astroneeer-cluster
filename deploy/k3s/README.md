# K3s 배포 구성

공통 리소스는 `base/`, 단일 노드와 멀티노드의 배치 차이는 각 `overlays/`에서 관리합니다. 현재 Kustomize 렌더링 대상은 `astro-router`, `astro-servers` 네임스페이스입니다.

```sh
kubectl kustomize deploy/k3s/overlays/single-node
kubectl kustomize deploy/k3s/overlays/multi-node
```

공통 단계에서 게임 StatefulSet, 체커 내부 Service, 라우터 제어 RBAC와 NetworkPolicy를 추가합니다. 단일 노드 오버레이는 영구 로컬 볼륨을, 멀티노드 오버레이는 재연결을 지원하는 CSI 볼륨과 분산 배치를 선택할 계획입니다. 실제 게임 이미지, 공개 IP와 UDP 포트, 저장 정책의 검증 기준은 [통합 SPEC](../../docs/SPEC.md)과 [멀티노드 설계](../../docs/kubernetes-multinode.md)에 있습니다.
