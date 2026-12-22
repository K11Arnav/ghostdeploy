# GhostDeploy

> **From pull request to production — know what could break, remember every review caveat, and rehearse the rollout natively inside Jira & Atlassian Rovo.**

[![Atlassian Forge](https://img.shields.io/badge/Atlassian-Forge%20(Node%2022)-0052CC?logo=atlassian&logoColor=white)](https://developer.atlassian.com/platform/forge/)
[![Jira Cloud](https://img.shields.io/badge/Jira%20Cloud-Issue%20Panel%20%2B%20Project%20Page-2684FF?logo=jira&logoColor=white)](https://www.atlassian.com/software/jira)
[![Atlassian Rovo](https://img.shields.io/badge/Atlassian%20Rovo-Native%20Agent%20%2B%203%20Actions-6554C0)](https://www.atlassian.com/software/rovo)
[![TypeScript](https://img.shields.io/badge/TypeScript-5.7-3178C6?logo=typescript&logoColor=white)](https://www.typescriptlang.org/)
[![Codegeist 2026](https://img.shields.io/badge/Codegeist%202026-Apps%20for%20Software%20Teams%20%2B%20Rovo-1F845A)](https://codegeist2026.devpost.com/)

---

## Why GhostDeploy Exists

Every engineering team knows the gap between **"CI is green + LGTM"** and **"safe in production"**:

- In a real merged Grafana PR ([grafana/grafana#134447](https://github.com/grafana/grafana/pull/134447)), a reviewer forced an HTTP `500`, discovered a toast storm on every dashboard open, and **approved the merge conditionally** — *"fine as a follow-up before rollout"* — while the author agreed to enable it on **1 dev stack only**. Standard GitHub + Jira tools immediately lose that condition after merge.
- Across real engineering teams, seven recurring failure modes cause outages despite green pipelines:
  1. **"Merged with caveats"** — approval conditions buried in PR comments never reach release time.
  2. **Silent breaking changes** — removing/renaming an API field breaks pinned Android/iOS/downstream consumers.
  3. **Destructive database migrations** — `DROP`/`RENAME COLUMN` breaks running pods during rolling deploys.
  4. **Stale approvals** — PR approved on an older commit before a force-push or follow-up commit (`review.commit_id !== headSha`).
  5. **Rubber-stamped LGTMs** — 1-word `"LGTM"` approvals on large/high-risk pricing, API, or schema diffs.
  6. **Flaky CI retries** — checks that failed and passed on retry hide real regressions behind a green badge.
  7. **Zombie feature flags** — flags shipped without a cleanup owner or removal obligation live forever.

**GhostDeploy separates release judgment into three independent gates:**

| Gate | Question Answered |
|---|---|
| **MERGE** | Is this candidate safe and reviewed fresh enough to enter `main`? |
| **DEPLOY** | Can this artifact coexist with live running versions, schema, and CI health? |
| **EXPOSE** | Are all reviewer-confirmed conditional approvals and scope limits satisfied before turning it on for users? |

---

## System Architecture

```mermaid
flowchart TB
    subgraph GH["Public GitHub (Any PR URL)"]
        PR["GitHub REST API<br/>pulls · files · reviews · comments · check-runs"]
        RAW["Zero-Rate-Limit Raw Discovery<br/>.ghostdeploy.json · CODEOWNERS<br/>package.json · pnpm-workspace · docker-compose · go.mod"]
    end

    subgraph FORGE["Atlassian Forge Runtime (nodejs22.x)"]
        direction TB
        RES["Forge Resolver (7 methods)<br/>forge-app/src/index.ts"]
        ROVO_FN["Rovo Action Handlers (3 actions)<br/>rovo-analyze-pr · rovo-get-gates · rovo-create-task"]

        subgraph ENGINE["Deterministic Analysis Engine (forge-app/src/analyzer/)"]
            DISC["Auto-Manifest Synthesizer<br/>Confirmed (.ghostdeploy.json) vs Inferred (CODEOWNERS + Imports)"]
            DET["7 Pain-Point Detectors<br/>API Contracts · SQL Migrations · Pricing/Tests<br/>Stale Approvals · Rubber-Stamp LGTM · Flaky CI · Zombie Flags"]
            COND["Conditional Approval Extractor<br/>Parses review caveats into tracked Release Conditions"]
            GATES["3-Gate Decision Engine<br/>MERGE · DEPLOY · EXPOSE"]
            ROLL["3-Strategy Rollout Planner<br/>Feature Flag Canary · Shadow Comparison · Expand-Migrate-Contract"]
        end

        KVS[("Forge KVS (@forge/kvs)<br/>Per-issue/project state · Conditions<br/>Created tasks · Cached repo manifests")]
        JIRA_API["Jira Cloud REST API v3 (@forge/api)<br/>Live JQL Incident Search · Create & Link Tasks · Seed Demo Incidents"]
    end

    subgraph ATL["Native Atlassian Jira & Rovo Surfaces"]
        PANEL["Jira Issue Panel<br/>(jira:issuePanel · React Custom UI)"]
        PAGE["Jira Project Page<br/>(jira:projectPage · Full-Width Workspace)"]
        ROVO["Atlassian Rovo Chat<br/>(rovo:agent · GhostDeploy Release Reviewer)"]
    end

    PR --> DISC
    RAW --> DISC
    PR --> DET
    PR --> COND
    DISC --> GATES
    DET --> GATES
    COND --> GATES
    GATES --> ROLL

    RES <--> ENGINE
    ROVO_FN <--> ENGINE
    RES <--> KVS
    ROVO_FN <--> KVS
    RES <--> JIRA_API
    ROVO_FN <--> JIRA_API

    PANEL <-->|"@forge/bridge invoke()"| RES
    PAGE <-->|"@forge/bridge invoke()"| RES
    ROVO <-->|"Native Rovo Agent Actions"| ROVO_FN
```

---

## Key Features

| Capability | How It Works (Real vs. Simulated) |
|---|---|
| **Works on ANY Public GitHub PR** | Paste any `https://github.com/owner/repo/pull/N` (or `owner/repo#N`). Fetches real diff patches, reviews, comments, and check-runs live. |
| **Auto-Generated `.ghostdeploy.json`** | If a repo lacks `.ghostdeploy.json`, GhostDeploy synthesizes one on the fly from `CODEOWNERS`, `package.json`, `pnpm-workspace.yaml`, `docker-compose.yml`, `go.mod`, and PR imports (0 GitHub API rate-limit cost), caches it in Forge KVS, and gives a 1-click **View / Copy `.ghostdeploy.json`** button. |
| **3 Independent Gates (`MERGE` / `DEPLOY` / `EXPOSE`)** | Toggling **Confirm Draft** or **Mark Satisfied** on Release Conditions immediately recomputes gates and persists in Forge KVS. |
| **Persistent Conditional Approval Tracker** | Extracts real reviewer caveats (e.g. `@harisrozajac` and `@jliuhq` on real Grafana PR #134447) into structured, owner-assigned Release Conditions with scope limits (`1 dev stack only`). |
| **7 Real-World Pain-Point Detectors** | Deterministic diff/metadata checks for breaking API fields, destructive SQL migrations, missing pricing/edge tests, stale approvals (`commit_id !== headSha`), rubber-stamp LGTMs, flaky CI retries, and zombie feature flag cleanup obligations. |
| **Live Jira Cloud Incident Matching & Task Creation** | Runs live JQL queries against the current Jira project to match past incidents (`[INC-291]`, `[INC-314]`, `[INC-328]`) and creates real Jira follow-up tickets linked (`Relates`) to the issue in 1 click. |
| **3-Strategy Rollout Planner & Rehearsal** | Dynamically scores & compares **Feature Flag Canary**, **Shadow Comparison**, and **Expand-Migrate-Contract** (plus combined multi-release sequence). *Rollout rehearsal telemetry is explicitly badged as simulated.* |
| **Native Atlassian Rovo Agent** | **GhostDeploy Release Reviewer** (`rovo:agent`) lives natively in Jira's Rovo Chat — zero extra frontend needed. Can analyze any PR, inspect saved KVS release gates for any Jira issue, and create real Jira remediation tasks directly from chat. |

---

## Repository Structure

This single repository hosts **both** the complete Atlassian Forge application (`forge-app/`) and the live multi-service e-commerce demo fixtures (`services/`, `migrations/`, `.ghostdeploy.json`) used by PR #1 and PR #2:

```text
.
├── forge-app/                          # Atlassian Forge application (deploy from here)
│   ├── manifest.yml                    # jira:issuePanel, jira:projectPage, rovo:agent, 3 actions
│   ├── package.json                    # @forge/api, @forge/kvs, @forge/resolver
│   ├── src/
│   │   ├── index.ts                    # 7 Forge Resolver methods + 3 Rovo action exports
│   │   ├── shared/types.ts             # Shared TypeScript contract (backend + UI)
│   │   ├── analyzer/
│   │   │   ├── github.ts               # Live GitHub API fetcher + zero-rate-limit auto-manifest
│   │   │   ├── engine.ts               # Deterministic detectors, 3-gate engine, 3 rollout plans
│   │   │   ├── presets.ts              # 3 quick-pick presets + rate-limit fallback snapshots
│   │   │   └── __tests__/engine.test.ts# 14 unit tests (node:test)
│   │   ├── jira/client.ts              # Live Jira Cloud REST API v3 (JQL, create, link, seed)
│   │   ├── storage/store.ts            # Forge KVS state + repo manifest cache
│   │   └── rovo/actions.ts             # Rovo Agent action handlers
│   └── static/ui/                      # React 18 + Vite Custom UI (pure CSS, Forge CSP-safe)
│       └── src/components/             # BlastRadiusGraph, GateBanner, ConditionsPanel, RolloutPanel, ReportTabs
├── services/                           # Sample e-commerce demo ("NimbusMart") for live PR #1 & #2
│   ├── pricing/calculatePrice.ts       # Pricing & rounding logic (INC-291 scenario)
│   ├── checkout/quoteController.ts     # Quote API contract (Android v4.2 / iOS v5.1)
│   └── subscriptions/renewalJob.ts     # Downstream renewal consumer
├── migrations/                         # SQL schema fixtures (expand-contract scenario)
├── .ghostdeploy.json                   # Committed service/client dependency manifest for demo shop
└── docs/
    ├── DEMO_AND_DEVPOST.md             # Demo video script & Devpost submission copy
    ├── PAIN_POINTS_RESEARCH.md         # Real-world developer pain-point research
    └── SUBMISSION_CHECKLIST.md         # Codegeist 2026 submission checklist
```

**Live Demo PRs on this repository:**
- **PR #1 (`feat/pricing-refactor-v2`):** Breaking API field rename (`price → finalPrice`), destructive SQL rename (`customer_status → account_status`), INC-291 discount rounding bug, unsafe flag default (`true`).
- **PR #2 (`fix/pricing-refactor-safe`):** Backward-compatible (`price` + `finalPrice`), safe additive migration, fixed rounding order, default-off flag, full regression tests.
- **Real External PR:** `https://github.com/grafana/grafana/pull/134447` (live auto-discovered Grafana `CODEOWNERS` + real conditional approval extraction).

---

## How to Run & Deploy (macOS / Linux)

### Option A — Easiest (2-Minute Install via Forge Sharing Link — No Setup Required)
1. Click the **GhostDeploy Forge Installation Link** (provided on Devpost / Atlassian Developer Console).
2. Select your Jira Cloud site and click **Accept & Install**.
3. Open any Jira project → click **GhostDeploy** in the left sidebar *(or open any Jira issue → click the **GhostDeploy** issue panel)*.
4. Click **Seed Demo Incidents** once (creates 3 realistic Jira bugs in your project so historical incident matching runs live).
5. Click any of the 3 presets — or paste **any public GitHub PR URL** — and click **Analyze PR**.
6. Open **Rovo Chat** in Jira's top bar → choose **GhostDeploy Release Reviewer** → try *"Analyze K11Arnav/ghostdeploy#1 for release risk"*.

### Option B — Run Locally & Deploy Your Own Forge Instance (macOS / Linux)

**Prerequisites:**
- **Node.js 22+** (`node -v`) and **npm**
- **Atlassian Forge CLI**: `npm install -g @forge/cli`
- A free **Atlassian Jira Cloud Developer site** (https://go.atlassian.com/cloud-dev)
- A classic **Atlassian API token** (https://id.atlassian.com/manage-profile/security/api-tokens — *use "Create API token", NOT "with scopes"*)

**1. Clone and install dependencies:**
```bash
git clone https://github.com/K11Arnav/ghostdeploy.git
cd ghostdeploy/forge-app
npm install
cd static/ui && npm install && cd ../..
```

**2. Run typecheck, unit tests (14/14), and UI production build:**
```bash
npm run typecheck
npm test
npm run build:ui
```

**3. Preview the UI locally in your browser (optional — standalone preview mode):**
```bash
cd static/ui && npm run dev
# Opens http://localhost:5173 with interactive preview mode outside Jira
```

**4. Authenticate, register, deploy, and install onto your Jira Cloud site:**
```bash
# Inside ghostdeploy/forge-app
forge login                        # Enter your Atlassian email + classic API token
forge register "GhostDeploy"       # Assigns your own Forge App ID in manifest.yml
forge lint                         # Verifies manifest & Rovo schemas (0 errors)
forge deploy -e production         # Bundles backend + static/ui/dist and uploads to Forge
forge install --site YOUR-SITE.atlassian.net --product jira --environment production
```

*(Note: If you are collaborating on the existing shared Forge App ID `ari:cloud:ecosystem::app/f2e11f3a-791b-4800-a185-cf9bc18a14a4`, skip `forge register` — the app owner just adds your Atlassian email as a contributor in Developer Console → GhostDeploy Space, and you run `forge deploy` directly.)*

---

## Forge Permissions & Privacy

- `read:jira-work` — Read current Jira issue/project context and search project issues via JQL for historical incident matching.
- `write:jira-work` — Create and link remediation/flag-cleanup tasks and seed optional demo incidents when clicked by the user.
- `storage:app` — Persist per-issue/project analysis reports, confirmed release conditions, and cached repo manifests in Forge KVS.
- External egress: `https://api.github.com` and `https://raw.githubusercontent.com` (public repository metadata & PR diffs only).

---

*Built for **Atlassian Codegeist 2026** — Apps for Software Teams + Best Agents using Rovo.*
