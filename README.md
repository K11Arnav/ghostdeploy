# GhostDeploy

![Atlassian Forge](https://img.shields.io/badge/Atlassian_Forge-3E4BDB)
![Jira Cloud](https://img.shields.io/badge/Jira_Cloud-0052CC)
![Rovo Agent](https://img.shields.io/badge/Rovo_Agent-9E4ADE)
![Node.js 22](https://img.shields.io/badge/Node.js_22-339933)
![React 18](https://img.shields.io/badge/React_18-61DAFB)
![TypeScript](https://img.shields.io/badge/TypeScript-3178C6)
![Codegeist 2026](https://img.shields.io/badge/Codegeist_2026-Software_Teams_%2B_Best_Agents_using_Rovo-FF6B35)

> From pull request to production: know what could break, remember every review caveat, and rehearse the rollout inside Jira & Rovo

GhostDeploy is a Forge app for Jira (Cloud) that turns any public GitHub pull request into a pre-merge release decision: blast radius, blocking findings, conditional approvals, real Jira incident matches, and a rehearsed rollout plan — surfaced in the Jira Issue Panel, the Jira Project Page, and a native Rovo Chat agent. Source: [github.com/K11Arnav/ghostdeploy](https://github.com/K11Arnav/ghostdeploy).

GhostDeploy competes in the Codegeist 2026 — Software Teams + Best Agents using Rovo prizes.

> [!NOTE]
> All paths in this README are relative to the root of the unified [`K11Arnav/ghostdeploy`](https://github.com/K11Arnav/ghostdeploy) repository (which contains the Forge app in `forge-app/` alongside the NimbusMart demo shop).

## The Real-World Problem

Every team runs the same loop: open a PR → review → merge → deploy → expose to users. The loop breaks in the gap between merge and rollout, and no tool catches it in time.

Real-world evidence: [Grafana PR #134447](https://github.com/grafana/grafana/pull/134447). The approving reviewer forced a 500 locally under `dashboards.publicDashboardBadgeFromApi`, saw a 500 toast on every dashboard open, still approved the merge only for one development stack, and the author agreed to test on one development stack before expanding. The discussion documents an intention; it does not establish whether the fix subsequently shipped. That is a caveat normal tools lose after merge.

The 7 developer pain points GhostDeploy solves (from the pain-points research):

1. **Rubber-stamped LGTMs / approval theater on huge diffs** — "A one-minute LGTM on a 2,000-line diff is usually one" ([Ionwarp](https://ionwarp.com/for/github-branch-protection)).
2. **"Merged with caveats"** — decisions are forgotten by deploy time ([ClawXiv failure-mode taxonomy](https://clawxiv.org/api/pdf/clawxiv.2604.00011)).
3. **Silent breaking changes to downstream/mobile consumers** ([Kognita](https://kognita.co/blog/api-contract-changes-break-more-than-you-think)).
4. **Zombie feature flags & forgotten flag cleanup** ([dev.to/avlcodemonkey](https://dev.to/avlcodemonkey-industries/feature-flag-pitfalls-how-to-turn-your-codebase-into-a-haunted-house-1b1m)).
5. **Stale approvals after force-push / rebase** ([GitLab #942](https://gitlab.com/gitlab-org/gitlab/-/issues/942)).
6. **Flaky CI / retry loops hiding real regressions** ([devops.com](https://devops.com/your-ci-retries-are-hiding-real-bugs)).
7. **Destructive DB migrations breaking rolling deploys** ([Batunet](https://batunet.com/en/knowledge/databases/zero-downtime-database-migrations)).

## TypeScript caller paths

Open **Blast Radius → TypeScript caller paths** to see which functions call code in a changed service file. For example, both `quoteOrder` and `runMonthlyRenewals` call `calculatePrice`. The file and line identify the function declaration at the pull request head. A path describes possible impact. It does not establish that a particular function changed or ran.

The [CI job](.github/workflows/ci.yml) checks out the PR head and runs the [TypeScript compiler analysis](forge-app/scripts/callers.mjs) over production TypeScript files in `services/`. It follows incoming calls for up to three hops and publishes up to 24 paths in a GitHub Actions notice. The job uses read-only permissions. No graph database or additional service is required.

Forge reads the annotation for the matching commit, checks its paths against the changed files, and includes the evidence in Jira and Rovo. Ask the Release Reviewer “Which functions could be affected by this pricing change? Include files and lines.” The evidence is advisory and cannot change release gates. Repositories without the workflow keep their existing analysis. Missing evidence can also mean the job is pending, the source was deleted, or a call could not be resolved statically.

Run `npm test --prefix forge-app` to check compiler resolution and the GitHub integration locally.

## System Architecture

```mermaid
flowchart TB
    PR["Any public GitHub PR URL"]
    GHREST["GitHub Live REST API (pulls, files, reviews, comments, check-runs)"]
    RAW["Zero-rate-limit raw discovery (.ghostdeploy.json, CODEOWNERS, package.json, pnpm-workspace.yaml, docker-compose.yml, go.mod)"]

    subgraph FORGE["Atlassian Forge backend (nodejs22.x)"]
        RES["Resolver"]
        RJV["Rovo action handlers: rovo-analyze-pr, rovo-get-gates, rovo-create-task"]
        ENG["Deterministic Analysis Engine (Contract / Schema / Pricing / Flag / Stale-Approval / Rubber-Stamp / Flaky-CI detectors + Conditional Approval Extractor + 3-Gate Engine + 3-Strategy Rollout Planner)"]
        KVS["Forge KVS (per-issue/project state + repo manifest cache)"]
        JIREST["Jira Cloud REST API v3 (JQL incident matching + remediation issue creation + issue linking)"]
    end

    subgraph NATIVE["Native Atlassian surfaces"]
        IP["Jira Issue Panel (jira:issuePanel)"]
        PP["Jira Project Page (jira:projectPage)"]
        ROVO["Native Rovo Chat Agent (rovo:agent)"]
    end

    PR --> RES
    GHREST --> RES
    RAW --> RES
    RES --> RJV
    RES --> ENG
    RJV --> JIREST
    ENG --> JIREST
    ENG --> KVS
    JIREST --> NATIVE
    KVS --> NATIVE
    ROVO --> RJV
```

External input: any public GitHub PR URL + live GitHub REST API (`pulls`, `files`, `reviews`, `comments`, `check-runs`) + zero-rate-limit raw repo discovery.

Backend anatomy (all names from [`forge-app/manifest.yml`](forge-app/manifest.yml)):

- **Resolver** — entry point for every Forge function and action.
- **Rovo action handlers** — `rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`.
- **Deterministic Analysis Engine** — Contract / Schema / Pricing / Flag / Stale-Approval / Rubber-Stamp / Flaky-CI detectors + Conditional Approval Extractor + 3-Gate Engine + 3-Strategy Rollout Planner.
- **Forge KVS** — per-issue/project state + repo manifest cache.
- **Jira Cloud REST API v3** — JQL incident matching + remediation issue creation + issue linking.
- **App ID** (from `forge-app/manifest.yml`): `ari:cloud:ecosystem::app/f2e11f3a-791b-4800-a185-cf9bc18a14a4`.

Native surfaces (zero extra frontend needed for Rovo):

- **Jira Issue Panel** (`jira:issuePanel`, module key `ghostdeploy-issue-panel`).
- **Jira Project Page** (`jira:projectPage`, module key `ghostdeploy-project-page`).
- **Native Rovo Chat Agent** (`rovo:agent`, module key `ghostdeploy-rovo-agent`, agent name "GhostDeploy Release Reviewer").

## Feature Highlights

| Capability | What it does |
|---|---|
| 3 Independent Gates — `MERGE` / `DEPLOY` / `EXPOSE` | Three independent gate decisions (`ALLOWED` / `CONDITIONAL` / `BLOCKED`) recomputed from findings and release conditions; one gate never implies another. |
| Auto-Generated `.ghostdeploy.json` + 1-click Copy | Service graph manifest auto-discovered from `.ghostdeploy.json`, CODEOWNERS, `package.json`, `pnpm-workspace.yaml`, `docker-compose.yml`, `go.mod` or PR files; shown in the blast radius graph with a 1-click **Copy .ghostdeploy.json**. |
| Persistent Conditional Approvals | Review comments become tracked release conditions (owner, scope limit, source quote, `blocksStage`); confirm/satisfy them and the decisions persist in Forge KVS per Jira issue/project. |
| 7 Real-World Pain-Point Detectors | Contract Watchlist, Schema Guard, Pricing Edge Cases, Feature-Flag Lifecycle (incl. Zombie Feature Flags), Stale Approvals, Rubber-Stamp LGTM, Flaky CI Retries. |
| Real Jira Incident Matching & 1-Click Task Creation | JQL search over the Jira project finds historical incidents that overlap the PR; one click creates a real Jira remediation task and links it (Relates) to the parent issue. |
| 3-Strategy Rollout Planner + Clearly Labeled Rehearsal Telemetry | `feature-flag-canary`, `shadow-comparison`, `expand-migrate-contract`; rehearsal telemetry is labeled "Simulated Rehearsal Telemetry — Not Live Prod Metrics". |
| Native Rovo Release Reviewer Agent | `rovo:agent` agent "GhostDeploy Release Reviewer" with actions `rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`. |

## The 7 Real-World Pain-Point Detectors

| # | Detector | Catches | Demo fixture | Blocks stage |
|---|---|---|---|---|
| 1 | Contract Watchlist | Removes/renames response fields that consumer contracts still require (e.g. quote `price` required by Android v4.2 and iOS v5.1) | PR #1 drops `price` in favor of `finalPrice` | `MERGE` |
| 2 | Schema Guard | `DROP COLUMN`, `DROP TABLE`, `TRUNCATE`, `RENAME COLUMN` without an expand-contract | PR #1 `migrations/002_replace_customer_status.sql` | `MERGE` |
| 3 | Pricing Edge Cases | Pricing changes without regression coverage for edge cases (rounding, expiry, currency precision) | INC-291: discount applied before the tax base | `MERGE` |
| 4 | Feature-Flag Lifecycle (incl. Zombie Feature Flags) | Flag default on (unsafe), default off without an off-path test, zombie feature flags (flag with no consumer / dead branch) | PR #1 `enableDynamicCoupons: true`; PR #2 `enableDynamicCoupons: false` + off-path test | `MERGE` |
| 5 | Stale Approvals | An approval was submitted against an older commit SHA (force-push / rebase) | — | `MERGE` |
| 6 | Rubber-Stamp LGTM | LGTM-only approvals on a high-risk or large diff, with no substantive review comment | — | `MERGE` |
| 7 | Flaky CI Retries | Check runs that failed/timed out/cancelled on one attempt and passed on a retry for the same head SHA | — | `DEPLOY` |

## Repository Structure

All paths are relative to the [`K11Arnav/ghostdeploy`](https://github.com/K11Arnav/ghostdeploy) repository root.

```
.
├── .ghostdeploy.json                    # Service graph manifest (services, owners, consumers, path mappings)
├── package.json                         # Root test runner (`npm test`) for the NimbusMart demo shop
├── docs/                                # Submission checklist, pain-points research, demo & Devpost copy
├── forge-app/                           # The Atlassian Forge app
│   ├── manifest.yml                     # Forge manifest: jira:issuePanel, jira:projectPage, rovo:agent, actions
│   ├── package.json
│   ├── tsconfig.json
│   ├── static/
│   │   └── ui/                          # React 18 + Vite UI source (built into static/ui/dist for the Forge resource)
│   └── src/
│       ├── index.ts                     # Resolver actions: getWorkspaceState, analyzePr, toggleCondition, addCondition, selectRolloutPlan, createJiraTask, seedDemoIncidents
│       ├── rovo/
│       │   └── actions.ts               # rovo-analyze-pr, rovo-get-gates, rovo-create-task
│       ├── analyzer/
│       │   ├── engine.ts                # detectors, conditions, blast radius, rollout plans, gate recomputation
│       │   ├── github.ts                # live GitHub PR fetch + raw repo discovery
│       │   ├── presets.ts               # one-click demo presets
│       │   └── __tests__/
│       ├── jira/
│       │   └── client.ts                # Jira Cloud REST API v3: incident search, task creation, seeded demo incidents
│       ├── storage/
│       │   └── store.ts                 # Forge KVS persistence (per-issue/project state, repo manifest cache)
│       └── shared/
├── migrations/
│   └── 001_initial_schema.sql
├── services/
│   ├── pricing/
│   │   ├── calculatePrice.ts
│   │   └── calculatePrice.test.ts
│   ├── checkout/
│   │   └── quoteController.ts
│   └── subscriptions/
│       └── renewalJob.ts
└── clients/
    └── mobile-contract.json             # Android v4.2 / iOS v5.1 quote contracts
```

Demo PRs (already open on [`K11Arnav/ghostdeploy`](https://github.com/K11Arnav/ghostdeploy)):

- **[PR #1](https://github.com/K11Arnav/ghostdeploy/pull/1) — `feat/pricing-refactor-v2` (breaking):** quote `price` removed in favor of `finalPrice` (Android v4.2 / iOS v5.1 still require `price`), discount-before-tax rounding bug (INC-291), `enableDynamicCoupons` defaulting to `true` (unsafe), and the destructive `migrations/002_replace_customer_status.sql`.
- **[PR #2](https://github.com/K11Arnav/ghostdeploy/pull/2) — `fix/pricing-refactor-safe` (safe fix):** quote keeps `price` (deprecated alias) and adds `finalPrice`, correct tax-before-discount rounding with INC-291 regression tests, `enableDynamicCoupons` defaulting to `false`, and the additive `migrations/002_add_account_status.sql`.

## Run & Deploy Locally (Developers)

Prerequisites: Node 22 (the demo shop tests require >= 22.6 for TypeScript type stripping), the Forge CLI (`npm install -g @forge/cli`), and an Atlassian account with Jira.

### 1. Build the Forge app

```bash
cd forge-app
npm install
(cd static/ui && npm install)
npm run typecheck
npm test
npm run build:ui
```

### 2. Run the demo shop tests

From the repository root:

```bash
npm test
```

### 3. Deploy the Forge app (Forge CLI)

```bash
cd forge-app
forge login
forge register
forge deploy -e production
forge install
```

## Judge Quickstart (2-Minute Test in Jira & Rovo)

1. Open the Forge sharing/install link on your Atlassian site and install the app (Dev Console → Distribution → Sharing).
2. Open any Jira issue or the Jira Project Page — the GhostDeploy issue panel / project page appears (zero extra frontend for `rovo:agent`).
3. Click **Seed Demo Incidents**.
4. Test Preset 1 (**Checkout Pricing Refactor**), Preset 2 (**Grafana #134447**), Preset 3 (**Checkout Pricing Safe Fix**), or paste any public GitHub PR URL into the PR input and click **Analyze PR**.
5. Open the **Release Conditions** tab, confirm + satisfy each draft condition (buttons **Confirm Draft** / **Mark Satisfied** / **Reopen**), and watch the `EXPOSE` gate unlock as the blocking conditions are satisfied.
6. Open **Rovo Chat** and ask the **GhostDeploy Release Reviewer** agent to analyze a PR (e.g. "Analyze https://github.com/grafana/grafana/pull/134447") or create a Jira follow-up task (e.g. "Create a Jira follow-up task in SCRUM for Android client compatibility").

## Liveness & Honesty

| Capability | Status |
|---|---|
| GitHub PR ingestion (`pulls`, `files`, `reviews`, `comments`, `check-runs`) | Live (GitHub REST API) |
| Repo discovery (`.ghostdeploy.json`, `CODEOWNERS`, `package.json`, `pnpm-workspace.yaml`, `docker-compose.yml`, `go.mod`) | Live (raw discovery, zero rate limit) |
| Jira incident JQL search | Live (Jira Cloud REST API v3) |
| Jira task creation | Live (Jira Cloud REST API v3) |
| Forge KVS | Live (@forge/kvs) |
| Rovo actions | Live (Forge functions) |
| Rollout rehearsal telemetry | **Simulated** — labeled "Simulated Rehearsal Telemetry — Not Live Prod Metrics" in the UI |

Bundled fallback PR snapshots are used only when GitHub is unreachable.

## Learn More

- [`forge-app/manifest.yml`](forge-app/manifest.yml) — Forge manifest, modules, actions.
- [`docs/DEMO_AND_DEVPOST.md`](docs/DEMO_AND_DEVPOST.md) — demo video script and Devpost copy.
- [`docs/PAIN_POINTS_RESEARCH.md`](docs/PAIN_POINTS_RESEARCH.md) — pain-point research with real-world evidence.
- [`docs/SUBMISSION_CHECKLIST.md`](docs/SUBMISSION_CHECKLIST.md) — Codegeist 2026 submission checklist.
