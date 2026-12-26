# astroneeer-cluster Development Guidelines

The Git remote is `git@github.com:astroneer-cluster/astroneeer-cluster.git`. Manage issues, commits, and pushes for integrated documentation and deployment in this repository.

If your user wants to install, use or remove game servers instead of changing this repository, follow [Coding assistants](manual/en/assistant.md) and skip the rest of this file.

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
3. **Track the work in GitHub.** Open or update an issue in the owning repository. Link the SPEC and, when applicable, the parent orchestrator issue. Record the GitHub issue number before starting implementation. Follow the [project workflow](#github-project-issue-management) through closure.
4. **Implement and verify.** Work on a short-lived branch based on the current `main`. Follow the repository's TDD and Tidy First practices and run the applicable checks.
5. **Open a pull request.** Target `main`, link the tracking issue, and include verification steps and results.
6. **Obtain code review.** Have someone other than the author review the pull request. Address blocking findings and rerun the applicable checks.
7. **Merge.** Merge into `main` once the required review, CI checks, and branch protection conditions are satisfied.

### GitHub Project issue management

Use the [Astroneer Cluster board](https://github.com/orgs/astroneer-cluster/projects/3/views/1) and [priority table](https://github.com/orgs/astroneer-cluster/projects/3/views/2) throughout steps 3–7.

- **Register.** For cross-repository work, add the owning issue as a GitHub sub-issue of the parent in `astroneer-cluster/orchestrator`. Open orchestrator issues and sub-issues of project items are added automatically. Verify membership for every issue. Use the issue’s **Projects** menu to add standalone child-repository issues and any missing items to Astroneer Cluster.
- **Plan.** Set `Status` to `Todo` for new work. Set `우선순위` to P0, P1 or P2 in delivery order, with P0 first. A parent used only for tracking may omit priority. Record the next action and any blocking issue references in `다음 작업 및 선행 조건`.
- **Start and review.** Move active work to `In Progress`. Refresh the next action and dependencies at review, handoff or blockage. Use `Refs` in partial PRs. Reserve `Closes` for a PR that satisfies all acceptance criteria.
- **Finish.** Record the merged PR and verification evidence in the issue. Keep it open while required checks remain. Close it when accepted and verify that the project moves it to `Done`. On reopening, restore `Todo` or `In Progress` and update the next action.

## Repository Work and Verification

For integrated design or deployment work assigned by the root, edit the integrated docs, K3s manifests, and operations scripts in this repository. Report the owning directory and contract changes to the root if Rust code or service APIs need updates. In the handoff, list changed files, single-node and multi-node impact, and separate manifest rendering from actual cluster verification.

- `manual/` is the user manual. It has the same pages in `en`, `ko` and `ja`. Change all three languages together and keep the same section order. Describe only what a released version does and what was tested. Keep development details out of it.
- `docs/` is for development. [docs/README.md](docs/README.md) lists the documents by type. Put a new document into the matching folder, add it to that list and delete a plan once it is done. Files that only point to a new place keep links from released versions working.
- `docs/PRD.md` defines integrated requirements, and `docs/SPEC.md` defines service contracts. Each Rust crate's `docs/` describes its implementation.
- Use TDD to define deployment failure criteria and verification steps first. Test start and stop, access isolation, and PVC retention with mock servers or an isolated cluster.
- Apply Tidy First by separating file structure, label, and overlay cleanup from deployment behavior changes. Use dedicated test volumes and clusters for verification.
- Reflect DDD service boundaries in namespaces and roles. Use Clean Architecture to place authentication, game control, UDP forwarding, and health checks in their respective execution boundaries. Use Clean Code to make the target cluster, errors, and state changes explicit in manifests and scripts.
- Keep common Kubernetes resources in `deploy/k3s/base/` and environment differences in `deploy/k3s/overlays/`. Put operator commands in `cli/src`. Keep the Ubuntu installer, the uninstaller and their tests in `scripts/k3s/`.
- Keep Kubernetes credentials, RCON passwords, world saves, and PVC backups out of Git. Manage PVC lifetimes independently of application lifetimes.
- When service contracts change, review the integrated SPEC and the affected service SPECs. Record actual verification separately from the design state.

## TypeScript operations

Follow [the CLI guide](cli/AGENTS.md) and [release procedure](docs/cli/release.md). Keep operator commands and isolated verification in cli/src. Stage only approved templates and fixtures via cli/assets.json. Run npm checks from this repository root. Changes to the legacy stop hook require an updated digest, new profile revisions and isolated Linux process tests.

For astroctl npm releases and release notes, use the [astroctl-release skill](.agents/skills/astroctl-release/SKILL.md). Publish only through the manual GitHub Actions workflow on reviewed main. The skill and release drafts stay outside the npm archive.
