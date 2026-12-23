export const router = 'astro-router'
export const games = 'astro-servers'

const roles = new Map([
  ['default', '네임스페이스를 지정하지 않은 워크로드의 기본 위치'],
  ['kube-system', 'K3s 핵심 서비스와 설치된 CoreDNS, Traefik, 스토리지 구성 요소'],
  ['kube-public', '클러스터 공용 정보. 실제 읽기 권한은 RBAC에서 확인'],
  ['kube-node-lease', '노드 상태 확인을 위한 Lease 갱신 기록'],
  [router, '관리 API, 시작·중지 제어기, UDP 릴레이와 선택한 터널 및 등록 검증기'],
  [games, '서버별 게임·체커 Pod, 내부 Service와 월드 PVC'],
])

export function namespaceRole(name: string) {
  return roles.get(name) ?? '추가 네임스페이스. 용도는 해당 워크로드와 운영자에게 확인'
}

const paths = [
  '관리자 → K3s API 6443/TCP(기본값). kubeconfig의 서버 주소와 RBAC 권한을 사용합니다.',
  '클러스터 DNS → CoreDNS 53/UDP·TCP. Service 이름을 클러스터 내부에서 조회합니다.',
  '노드 관리에는 kubelet 10250/TCP를 사용합니다. 내장 etcd 서버 간 2379·2380/TCP와 Flannel VXLAN 8472/UDP는 해당 구성을 쓸 때만 필요합니다.',
  '운영자 → HTTPS 443/TCP → Traefik /api → astro-api 8080/TCP. 외부에서는 Bearer 토큰으로 인증합니다.',
  'astro-api → astro-router-control 8443/TCP. 게임 시작과 중지를 요청합니다.',
  '제어기 → 체커 8443/TCP(상태), astro-api → 체커 8444/TCP(관리). 각 경로는 별도 mTLS 인증을 사용합니다.',
  '체커 → 같은 Pod의 RCON 127.0.0.1:1234/TCP. Service나 노드 포트로 공개하지 않습니다.',
  '게임 클라이언트 → 승인된 UDP 주소 → 릴레이 → 게임 Service → 게임 Pod. 기본 게임 포트는 8777/UDP입니다.',
  '정적 예시에서 factory-relay와 second-relay는 각각 8777/UDP를 내부 18777/UDP와 18778/UDP로 전달합니다.',
  'Playit v2는 예약한 UDP 포트를 전 구간에서 사용합니다. 외부 주소는 터널 설정에서 확인합니다.',
  '선택적 자동 생성 시 릴레이 → 제어기 8445/TCP, Kubernetes API → astro-admission 443/TCP → 9443/TCP입니다.',
  '동적 릴레이의 내부 준비 상태 확인에는 8446/TCP를 사용합니다.',
]

export const limits = [
  'Service의 port는 진입점, targetPort는 대상입니다. 이름으로 지정한 대상의 숫자는 일치하는 Pod와 워크로드 선언에서 추정합니다.',
  'ClusterIP는 클러스터 내부 주소입니다. NodePort는 노드 포트, LoadBalancer는 부하 분산기 요청, hostPort는 Pod의 호스트 포트 매핑입니다.',
  'NetworkPolicy 목록만으로 실제 차단 여부를 판정할 수 없습니다. 방화벽과 외부 접속은 별도 검증이 필요합니다.',
  'Pod의 Ready는 월드 준비나 외부 접속 성공을 보장하지 않습니다. astroctl status <서버>와 실제 클라이언트로 확인하세요.',
]

export function explain() {
  const namespaces = Array.from(roles, ([name, description]) => ({ name, description }))
  const steps = [
    'K3s 생성 후 astroctl doctor --context NAME으로 노드와 StorageClass를 확인하세요.',
    '서버별 StatefulSet은 0개로 중지할 수 있습니다. PVC에는 월드와 체커 상태가 보존되므로 삭제하지 마세요.',
    '배포 후 astroctl cluster verify --context NAME과 astroctl cluster ports --context NAME으로 실제 구성을 확인하세요.',
  ]
  return {
    data: { source: 'guide', namespaces, paths, limits, steps },
    text: [
      'K3s와 Astroneer 기본 구성 안내 (오프라인, 실제 조회 없음)',
      ...namespaces.map(({ name, description }) => `  ${name}  ${description}`),
      '\n통신 경로와 선택 구성',
      ...paths.map((path) => '  ' + path),
      '\n조회 결과 해석',
      ...limits,
      '\n설치 점검 순서',
      ...steps,
    ].join('\n'),
    ok: true,
  }
}
