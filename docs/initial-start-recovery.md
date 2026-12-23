# Verify recovery after a lost first-start reply

Run this test in a disposable provisioning cluster with two API replicas, two free fixture slots, and mock games. The [provisioning verification guide](provisioning-verification.md) covers the rest of the fixture and its recovery checks.

## Prepare the response gate

1. Run [provisioning-response-gate.ts](../cli/src/exercises/provisioning-response-gate.ts) in a dedicated Node.js 24 Pod with astroctl 0.2+ installed and private Service in `astro-router`. Use `app.kubernetes.io/name=provisioning-response-gate`, name the container `response-gate`, and set the command to `astroctl lab provisioning-response-gate --server provisioning-good --tls-dir /tls --state-dir /tmp/response-gate`. Mount test TLS materials read-only at `/tls`, and give the Pod a fresh writable state directory. Use the same name for the Pod and Service, `provisioning-response-gate`, and expose TCP 8443 internally.
2. Use a test server certificate and key (`tls.crt` and `tls.key`) for `provisioning-response-gate.astro-router.svc`. Supply the test API client trust bundle as `client-ca.crt`, the test Router server trust bundle as `ca.crt`, and a dedicated test Router client certificate and key as `client.crt` and `client.key`. Keep the test credentials out of Git and test output.
3. Allow API Pods to reach the gate on TCP 8443 and allow only the gate's fixture label to use the extra TCP 8443 ingress rule on the Router control Pods. Keep the existing Router Service and the gate off the public ingress. Set `router_control.url` in the disposable API deployment to `https://provisioning-response-gate.astro-router.svc:8443` and supply the test gate server CA to the API. The gate verifies the upstream Router certificate and requires a trusted client certificate downstream.

## Capture the recovery evidence

Use the existing [recovery verifier](../cli/src/exercises/verify-provisioning-recovery.ts) with `--response-gate-pod provisioning-response-gate`. Supply `--server provisioning-good` first and use a different fresh fixture ID for the second server. Keep the other recovery arguments from the provisioning verification guide. The gate forwards ordinary Router requests and holds the selected world's successful first-start responses after reading them from Router control. It closes those connections without sending the response to the API.

The verifier checks the Router slot ConfigMap for the committed first-start operation and verifies that the registration still has no `startupOperationId`. It replaces all API Pods with the gate closed and repeats those checks. It then releases responses and verifies that the first accepted reply after release carries the original Router operation ID, route revision and request key fingerprint. The final registration must record the same Router operation ID. The normal recovery checks still verify the retained claim, game Pod, checker access, and independent UDP paths. The JSON result includes `lost_initial_start_response` when the option is enabled.

Use fresh IDs, two free slots, and a fresh gate state directory for another run. If a run fails, keep the evidence and follow the [provisioning recovery procedure](SPEC.md#recovery-and-acceptance). Keep the fault fixture outside production.
