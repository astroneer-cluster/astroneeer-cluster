# Amazon EKS with Fargate

Prepare the [common site files](../README.md#prepare-the-site) under `deploy/eks-site`. This guide uses IPv4, static EFS volumes and one internet-facing Network Load Balancer per world. It assumes a fresh EKS cluster and an AWS Load Balancer Controller with IAM permissions. Verify the traffic and storage design before migrating a live site.

## Prepare the cluster

Use private subnets with outbound NAT for the Fargate Pods and public subnets for the load balancers. The following example creates billable resources in Seoul. Check the active AWS account first. The initial profile covers `kube-system` and `default`. Add profiles for the two application namespaces and install the AWS Load Balancer Controller in `kube-system` with its own AWS permissions. Confirm DNS and controller readiness before creating Services. [Fargate setup](https://docs.aws.amazon.com/eks/latest/userguide/fargate-getting-started.html) · [Load Balancer Controller](https://docs.aws.amazon.com/eks/latest/userguide/aws-load-balancer-controller.html)

```bash
export PROVIDER=eks SITE=deploy/eks-site
REGION=ap-northeast-2
CLUSTER=astro-test
export CTX=astro-eks-test
aws sts get-caller-identity
eksctl create cluster --name "$CLUSTER" --region "$REGION" --fargate || exit 1
for namespace in astro-servers astro-router; do
  eksctl create fargateprofile --cluster "$CLUSTER" --region "$REGION" \
    --name "$namespace" --namespace "$namespace" || exit 1
done
aws eks update-kubeconfig --region "$REGION" --name "$CLUSTER" --alias "$CTX" || exit 1
aws eks list-fargate-profiles --region "$REGION" --cluster-name "$CLUSTER"
kubectl --context "$CTX" -n kube-system get pods
```

Set equal CPU and memory requests and limits for each container. Check the resulting Fargate size and ephemeral storage after scheduling. Test Wine, Steam download and graceful game shutdown with the actual image. [Fargate Pod sizing](https://docs.aws.amazon.com/eks/latest/userguide/fargate-pod-configuration.html)

## Reserve world storage

Fargate mounts EFS using static PVs. Create an EFS file system with mount targets in the Pod availability zones. Allow TCP 2049 from the game and restore Pod security groups to the mount targets. Create two access points with separate root directories, such as `/factory` and `/second`, and POSIX owner UID/GID 1000. [Fargate storage](https://docs.aws.amazon.com/eks/latest/userguide/fargate.html) · [EFS access points](https://docs.aws.amazon.com/efs/latest/ug/efs-access-points.html)

For new root directories, set each access point's `CreationInfo` with `OwnerUid: 1000`, `OwnerGid: 1000` and `Permissions: "0770"`. EFS uses these settings to create a missing directory at first mount. [EFS root directory settings](https://docs.aws.amazon.com/efs/latest/ug/enforce-root-directory-access-point.html)

Add these entries to the site's existing `patches` list. The class name `astro-efs` identifies the static volumes. The claim template and both PVs must match.

```yaml
  - target:
      kind: StatefulSet
      namespace: astro-servers
      labelSelector: app.kubernetes.io/name=astroneer-game
    patch: |-
      - op: replace
        path: /spec/volumeClaimTemplates/0/spec/storageClassName
        value: astro-efs
      - op: replace
        path: /spec/volumeClaimTemplates/0/spec/accessModes
        value: [ReadWriteMany]
```

After creating the namespaces, apply a separate storage manifest with one PV per world. Copy the example for `second`, changing the PV name, claim name and access point ID. Replace the volume handle with the real file system and access point IDs. The capacity is a Kubernetes binding value. EFS does not enforce it as a directory quota.

```yaml
apiVersion: v1
kind: PersistentVolume
metadata:
  name: astro-factory
spec:
  capacity: {storage: 5Gi}
  accessModes: [ReadWriteMany]
  persistentVolumeReclaimPolicy: Retain
  storageClassName: astro-efs
  claimRef:
    namespace: astro-servers
    name: saved-factory-0
  mountOptions: [tls]
  csi:
    driver: efs.csi.aws.com
    volumeHandle: fs-EXAMPLE::fsap-FACTORY
```

Before first startup, create each PVC explicitly in `astro-servers` with the name in the [common table](../README.md#prepare-the-site), class `astro-efs`, access mode `ReadWriteMany`, size `5Gi` and `spec.volumeName` set to its PV. Verify both bindings before mounting. EFS permits concurrent writers. Keep the controller's zero-or-one replica policy and confirm the previous game process has exited before restoring or replacing a Pod.

## Isolate the Pods

Amazon VPC CNI does not enforce Kubernetes NetworkPolicy on Fargate. Use [security groups for Pods](https://docs.aws.amazon.com/eks/latest/userguide/security-groups-for-pods.html) with a separate SecurityGroupPolicy for each workload. The namespace and Pod labels must match the rendered templates. Check the security groups on the resulting network interfaces and test denied connections before exposing the site. [Network policy limitations](https://docs.aws.amazon.com/eks/latest/userguide/cni-network-policy.html)

| Source | Destination | Allowed traffic |
| --- | --- | --- |
| ALB | API | TCP 8080 |
| API | Controller and checker | TCP 8443 and 8444 respectively |
| Controller | Checker | TCP 8443 |
| NLB | Relay | UDP 18777 or 18778 and the TCP health port |
| Relay | Game | UDP 8777 |

Allow required DNS, Kubernetes API, image, EFS and game service traffic separately. Review all attached groups for broader rules. Do not allow remote TCP 1234. Keep internal mTLS and API authentication enabled.

## Configure public endpoints

Reserve an Elastic IP for each public subnet used by each NLB. The game advertises one IPv4 per server. For a first trial, use one public subnet per NLB and place the relay in the corresponding availability zone. This limits availability. For a multi-zone deployment, verify the advertised address and return path from external clients before accepting it. [NLB address allocation](https://docs.aws.amazon.com/eks/latest/userguide/network-load-balancing.html)

The current [relay](../k3s/base/relay/relay.yaml) exposes only UDP. Add a TCP or HTTP health endpoint on the relay Pod before using NLB. It must reflect the UDP listener state even when the game is stopped. A sidecar that always returns success cannot establish this. Verify that the target becomes unhealthy when the listener fails. [NLB UDP health checks](https://docs.aws.amazon.com/elasticloadbalancing/latest/network/target-group-health-checks.html)

Add a Service patch for each server. The example assumes an implemented HTTP health endpoint on TCP 8081. Use the actual subnet and EIP allocation IDs, and preserve the named UDP target port from the base. Configure player source ranges on the NLB security group.

```yaml
apiVersion: v1
kind: Service
metadata:
  name: factory-relay
  namespace: astro-router
  annotations:
    service.beta.kubernetes.io/aws-load-balancer-type: external
    service.beta.kubernetes.io/aws-load-balancer-nlb-target-type: ip
    service.beta.kubernetes.io/aws-load-balancer-scheme: internet-facing
    service.beta.kubernetes.io/aws-load-balancer-subnets: subnet-EXAMPLE
    service.beta.kubernetes.io/aws-load-balancer-eip-allocations: eipalloc-FACTORY
    service.beta.kubernetes.io/aws-load-balancer-healthcheck-protocol: HTTP
    service.beta.kubernetes.io/aws-load-balancer-healthcheck-port: "8081"
    service.beta.kubernetes.io/aws-load-balancer-healthcheck-path: /healthz
spec:
  type: LoadBalancer
```

Replace the Traefik Ingress with an ALB Ingress using `ingressClassName: alb`, IP targets, an ACM certificate and an HTTPS listener. Keep the `/api` prefix and the API Service's port 8080. For an authenticated API, use `/api/me` as the health check path and configure the ALB success code as 401 after confirming that an unauthenticated request returns that status. [ALB configuration](https://docs.aws.amazon.com/eks/latest/userguide/alb-ingress.html)

## Verify

Run the [common checks and deployment](../README.md#check-and-apply-a-fresh-site). Check both PVs, the NLB targets and the ALB before running the [world tests](../README.md#restore-and-verify).

```bash
kubectl --context "$CTX" -n astro-servers get pvc
kubectl --context "$CTX" -n astro-router get services,ingress
aws elbv2 describe-target-health --region "$REGION" --target-group-arn "$TARGET_GROUP_ARN"
```

Repeat the target check for each NLB and the ALB. Confirm that the registry uses the allocated IPv4 addresses, that clients reach their assigned worlds and that replacing the relay Pod restores traffic. Record any loss during the replacement.
