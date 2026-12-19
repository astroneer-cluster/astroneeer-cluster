# astroneeer-cluster Development Guidelines

The Git remote is `git@github.com:astroneer-cluster/astroneeer-cluster.git`. Manage issues, commits, and pushes for integrated documentation and deployment in this repository.

## Trunk-Based Development

Trunk-Based Development is the default workflow for this repository.

- Use `main` as the trunk. Integrate small, independently verifiable changes frequently and aim to integrate at least daily during active work.
- Base each short-lived branch on the current `main` and target `main` in its pull request. Aim to merge within two days, including review, and retire the branch after integration.
- Run the applicable repository checks before integrating and follow the repository's branch protection and CI requirements.
- For cross-repository changes, coordinate the integration order with the orchestrator and keep each intermediate state compatible.

[Trunk-Based Development guide](https://trunkbaseddevelopment.com/)

## Delivery Workflow

Use these steps for every repository change.

1. **Brainstorm.** Agree on the goal, scope, approach, and acceptance criteria.
2. **Record the SPEC.** Document expected behavior, deliverables, acceptance criteria, and dependencies before implementation.
3. **Track the work in GitHub.** Open or update an issue in the owning repository. Link the SPEC and, when applicable, the parent orchestrator issue. Record the GitHub issue number before starting implementation.
4. **Implement and verify.** Work on a short-lived branch based on the current `main`. Follow the repository's TDD and Tidy First practices and run the applicable checks.
5. **Open a pull request.** Target `main`, link the tracking issue, and include verification steps and results.
6. **Obtain code review.** Have someone other than the author review the pull request. Address blocking findings and rerun the applicable checks.
7. **Merge.** Merge into `main` once the required review, CI checks, and branch protection conditions are satisfied.

## Repository Work and Verification

For integrated design or deployment work assigned by the root, edit the integrated docs, K3s manifests, and operations scripts in this repository. Report the owning directory and contract changes to the root if Rust code or service APIs need updates. In the handoff, list changed files, single-node and multi-node impact, and separate manifest rendering from actual cluster verification.

- `docs/PRD.md` defines integrated requirements, and `docs/SPEC.md` defines service contracts. Each Rust crate's `docs/` describes its implementation.
- Use TDD to define deployment failure criteria and verification steps first. Test start and stop, access isolation, and PVC retention with mock servers or an isolated cluster.
- Apply Tidy First by separating file structure, label, and overlay cleanup from deployment behavior changes. Use dedicated test volumes and clusters for verification.
- Reflect DDD service boundaries in namespaces and roles. Use Clean Architecture to place authentication, game control, UDP forwarding, and health checks in their respective execution boundaries. Use Clean Code to make the target cluster, errors, and state changes explicit in manifests and scripts.
- Keep common Kubernetes resources in `deploy/k3s/base/` and environment differences in `deploy/k3s/overlays/`. Put local commands and operations automation in `scripts/k3s/`.
- Keep Kubernetes credentials, RCON passwords, world saves, and PVC backups out of Git. Manage PVC lifetimes independently of application lifetimes.
- When service contracts change, review the integrated SPEC and the affected service SPECs. Record actual verification separately from the design state.
