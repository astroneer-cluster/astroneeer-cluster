# Prepare the Playit agent Secret

The Playit pilot reads `secret-key` from the Kubernetes Secret `astro-router/playit-agent`. Run the bootstrap after creating the `astro-router` namespace and before applying the agent overlay. Select the context explicitly.

```sh
python3 scripts/k3s/configure-playit-secret.py --context "$TEST_CONTEXT"
```

The command prompts on a terminal with echo disabled. For unattended use, provide `--secret-file PATH` pointing to a regular file owned by the operator with no group or other permissions. Write the raw hexadecimal agent key into that file. The script submits the Secret via stdin to `kubectl create` and prints the Secret name. It preserves an existing Secret, including when another installer creates it concurrently. Grant the operator permission to get and create this Secret. Configure Kubernetes auditing to omit Secret request and response bodies. [Kubernetes Secret practices](https://kubernetes.io/docs/concepts/security/secrets-good-practices/)
