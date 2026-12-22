# GhostDeploy Demo & Devpost Submission

This document contains everything needed to submit the Codegeist 2026 Devpost
entry: the exact 3:55-minute (235 s) YouTube demo video script (still safely
under the 5:00 Codegeist maximum), the ready-to-paste Devpost submission
copy, and the 3-command GitHub push & PR creation checklist.

The demo repository lives at:

`/home/arnav_kulkarni/.t3/scratch/2026-12-20-https-codegeist2026-devpost-com-research-f32c16db/sample-ecommerce-repo/`

The GhostDeploy Forge app (manifest + UI) lives next to it in
`/home/arnav_kulkarni/.t3/scratch/2026-12-20-https-codegeist2026-devpost-com-research-f32c16db/ghostdeploy/`.

---

# Part 1: 3:55-minute YouTube demo video script

Total runtime: **3 minutes 55 seconds (3:55 / 235 seconds)**.

Scenes are cumulative. Each scene lists the on-screen action, the exact click
(or keystrokes), and the voiceover lines. The voiceover is what gets recorded;
the on-screen actions are the click path to rehearse.

| # | Scene | Time | Duration |
|---|---|---|---|
| 1 | Problem | 0:00 – 0:20 | 20 s |
| 2 | Real Jira Issue + GhostDeploy | 0:20 – 0:40 | 20 s |
| 3 | Analyzing the Breaking E-Commerce PR | 0:40 – 1:00 | 20 s |
| 4 | Blast Radius + Real Jira Incident Match | 1:00 – 1:20 | 20 s |
| 5 | Conditional Approval Tracking | 1:20 – 1:40 | 20 s |
| 6 | 3 Rollout Plans & Rehearsal | 1:40 – 2:10 | 30 s |
| 7 | Real Grafana #134447 Live PR Demo | 2:10 – 2:40 | 30 s |
| 8 | One-Click Jira Remediation Task | 2:40 – 3:00 | 20 s |
| 9 | Fixing PR & Gates Turning Green | 3:00 – 3:30 | 30 s |
| 10 | Native Rovo Agent (Rovo Chat) | 3:30 – 3:55 | 25 s |

---

## Scene 1 — Problem (0:00 – 0:20)

- **On screen:** Terminal/IDE view of `sample-ecommerce-repo`, then the GitHub
  repo page `https://github.com/K11Arnav/ghostdeploy-demo-shop`.
- **Exact clicks:**
  1. Click the repo folder `sample-ecommerce-repo` in the file tree.
  2. Click the GitHub URL `https://github.com/K11Arnav/ghostdeploy-demo-shop`.
- **Voiceover:**
  - "Your main branch is live. A pricing change lands, a checkout contract
    changes, and a schema column disappears. Nobody can see the blast radius
    before the deploy."
  - "Every one of those changes touches real users: cart totals, mobile app
    contracts, and the customers table."

## Scene 2 — Real Jira Issue + GhostDeploy (0:20 – 0:40)

- **On screen:** Jira issue view with the GhostDeploy issue panel open.
- **Exact clicks:**
  1. Click the GhostDeploy issue panel on the Jira ticket.
  2. Click the GhostDeploy app card / "Open in GhostDeploy" action.
- **Voiceover:**
  - "A real Jira issue is open. GhostDeploy reads it and checks the repo
    manifest."
  - "Three gates appear: Merge, Deploy, Expose."

## Scene 3 — Analyzing the Breaking E-Commerce PR (0:40 – 1:00)

- **On screen:** GitHub PR page for `feat/pricing-refactor-v2`.
- **Exact clicks:**
  1. Click the PR `feat/pricing-refactor-v2`.
  2. Click the file `services/pricing/calculatePrice.ts`.
  3. Click the diff hunk header "INC-291".
- **Voiceover:**
  - "We open PR number one: feat/pricing-refactor-v2."
  - "GhostDeploy analyzes the diff against the manifest: services,
    owners, consumers, migrations."

## Scene 4 — Blast Radius + Real Jira Incident Match (1:00 – 1:20)

- **On screen:** GhostDeploy blast radius graph and findings list.
- **Exact clicks:**
  1. Click node `pricing-engine`.
  2. Click node `checkout-api`.
  3. Click node `account-db`.
- **Voiceover:**
  - "Blast radius: pricing-engine feeds checkout-api, cart-service and
    subscription-renewals."
  - "checkout-api feeds checkout-web, android-app-v4.2, ios-app-v5.1 and
    invoice-worker."
  - "account-db feeds checkout-api, subscription-renewals and reporting-etl."
  - "And the historical incident INC-291 matches this rounding change."

## Scene 5 — Conditional Approval Tracking (1:20 – 1:40)

- **On screen:** GhostDeploy conditions panel.
- **Exact clicks:**
  1. Click the condition "INC-291 regression test".
  2. Click the condition "quote contract must keep `price`".
  3. Click the condition "schema change needs an expand step".
- **Voiceover:**
  - "Approval is conditional: the merge needs the INC-291 regression test."
  - "The quote contract must keep `price` for Android v4.2 and iOS v5.1."
  - "And the schema change needs an expand step."

## Scene 6 — 3 Rollout Plans & Rehearsal (1:40 – 2:10)

- **On screen:** Rollout plans list: `feature-flag-canary`, `shadow-comparison`,
  `expand-migrate-contract`.
- **Exact clicks:**
  1. Click plan `feature-flag-canary`.
  2. Click plan `shadow-comparison`.
  3. Click plan `expand-migrate-contract`.
  4. Click the rehearsal simulation result.
- **Voiceover:**
  - "Three rollout plans: feature-flag-canary, shadow-comparison and
    expand-migrate-contract."
  - "Rehearsal compares candidate and control: HOLD for the destructive
    migration, ADVANCE for the flag fix."

## Scene 7 — Real Grafana #134447 Live PR Demo (2:10 – 2:40)

- **On screen:** Grafana PR #134447 page and the dashboard public badge.
- **Exact clicks:**
  1. Click the PR `https://github.com/grafana/grafana/pull/134447`.
  2. Click the approving review comment.
  3. Click the author reply.
- **Voiceover:**
  - "Grafana PR number 134447: the reviewer forced a 500 and still approved."
  - "The dashboard's public badge uses an API lookup, and the sharing
    drawer was the right place for the error."

## Scene 8 — One-Click Jira Remediation Task (2:40 – 3:00)

- **On screen:** Jira issue/ task view.
- **Exact clicks:**
  1. Click the "Create Jira task" action.
  2. Click the task to open it.
- **Voiceover:**
  - "One click creates the remediation task: scope the test to one stack,
    fix the dashboard badge lookup, and link the regression check."

## Scene 9 — Fixing PR & Gates Turning Green (3:00 – 3:30)

- **On screen:** GitHub compare view of `main...fix/pricing-refactor-safe`.
- **Exact clicks:**
  1. Click branch `fix/pricing-refactor-safe`.
  2. Click file `services/checkout/quoteController.ts`.
  3. Click file `migrations/002_add_account_status.sql`.
  4. Click the green checks on the PR.
- **Voiceover:**
  - "PR two, fix/pricing-refactor-safe: the quote keeps `price` as a
    deprecated alias."
  - "The migration adds the column instead of renaming it."
  - "The flag defaults to off, and the gates turn green."

## Scene 10 — Native Rovo Agent (3:30 – 3:55)

- **On screen:** Jira issue view with the GhostDeploy issue panel open, then the Rovo Chat panel.
- **Exact clicks:**
  1. Open the Rovo Chat (Rovo icon / agent pane).
  2. Ask: "GhostDeploy Release Reviewer, analyze https://github.com/grafana/grafana/pull/134447".
  3. Ask: "Create a Jira follow-up task in SCRUM for Android client compatibility".
- **Voiceover (25 s):**
  - "The GhostDeploy Release Reviewer runs as a native Rovo agent: no extra frontend."
  - "It calls rovo-analyze-pr, returns the gate verdicts and findings, and can call rovo-create-task to open a real Jira follow-up."

---

# Part 2: Devpost submission copy

Paste the following into the Devpost submission form.

## Tagline

**Simulate a breaking e-commerce PR before it ships — blast radius, gates, rollout rehearsal and Jira remediation in one click.**

## Category & Bonus Prizes

- **Category:** Apps for Software Teams.
- **Bonus Prize (claim):** Best Agents using Rovo (official rules: Best Agents - Rovo/Assignable agents), with evidence in `ghostdeploy/manifest.yml`: the rovo:agent module (key `ghostdeploy-rovo-agent`, name "GhostDeploy Release Reviewer") and the Rovo actions `rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`.

## Inspiration

- Every deploy starts with a PR, and every PR has consequences nobody can see
  yet: which services are affected, which external clients break, which
  historical incidents match, and whether rollout can expand.
- We used the real history of this hackathon: a Grafana PR where a reviewer
  forced a 500 locally, still approved the merge, and the author only planned
  to test on one development stack. The discussion documented an intention,
  not a fix.
- We also used the real GhostDeploy reviewer playbook: a merge can put code
  into a production build even when a feature is off. Three decisions must
  be checked independently: Merge, Deploy and Expose.

## What it does

- **Repo manifest:** `.ghostdeploy.json` declares services, owners,
  consumers and file path mappings for a multi-service e-commerce shop.
- **Auto-Generated `.ghostdeploy.json`:** GhostDeploy auto-discovers repo
  topology (`.ghostdeploy.json`, CODEOWNERS, `package.json`,
  `pnpm-workspace.yaml`, `docker-compose.yml`, `go.mod`) or synthesizes the
  service graph, and the UI offers a 1-click **Copy .ghostdeploy.json**.
- **Blast radius:** maps changed files to affected services, clients and
  databases.
- **Gate decisions:** Merge / Deploy / Expose verdicts with blockers.
- **Real Jira incident match:** finds historical incidents (INC-291,
  Grafana #134447) that overlap the PR.
- **Conditional approval tracking:** turns review comments into conditions
  with owner, scope limit and evidence.
- **Three rollout plans:** feature-flag-canary, shadow-comparison and
  expand-migrate-contract, each with stages, exit criteria and rollback
  triggers.
- **One-click Jira remediation task:** creates a Jira task from a
  conditional approval.
- **7 Real-World Pain-Point Detectors:** Contract Watchlist, Schema Guard,
  Pricing Edge Cases, Feature-Flag Lifecycle (incl. Zombie Feature Flags),
  Stale Approvals, Rubber-Stamp LGTM, Flaky CI Retries.
- **Native Rovo Release Reviewer Agent:** `rovo:agent` (agent name
  "GhostDeploy Release Reviewer") with the Rovo actions
  `rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`.
- **Live demo repo:** `sample-ecommerce-repo` with a clean baseline on
  `main`, a breaking PR branch `feat/pricing-refactor-v2`, and a safe fix
  branch `fix/pricing-refactor-safe`.

## How we built it on Atlassian Forge

- Built on the **Atlassian Forge** platform (manifest with the
  `jira:issuePanel` and `jira:projectPage` modules, a Node.js function
  resolver, and the Forge UI).
- The manifest (`ghostdeploy/manifest.yml`) also declares the `rovo:agent`
  module (agent name "GhostDeploy Release Reviewer") and the Rovo actions
  `rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`.
- Uses Forge **issue panel** and **project page** to embed GhostDeploy
  analysis directly in Jira. The `rovo:agent` native Rovo Chat agent needs
  no extra frontend.
- Uses GitHub as the data source for PRs, reviews and the real Grafana
  incident, with a fallback snapshot when GitHub is unreachable.
- The sample repo is plain TypeScript + SQL so judges can reproduce the
  analysis locally.

## Challenges

- Making the sample repo realistic without over-building: only the files
  needed to demo blast radius, contracts and migrations.
- Encoding the INC-291 rounding bug and the Grafana #134447 incident in a
  way that is visible in the demo without a real production environment.
- Keeping the demo at 3:55 (under the 5:00 Codegeist maximum) for the YouTube video.

## Accomplishments

- A clean multi-service e-commerce demo repo with git branches:
  `main`, `feat/pricing-refactor-v2`, `fix/pricing-refactor-safe`.
- PR #1 (`feat/pricing-refactor-v2`): discount rounding before tax (INC-291
  bug), new `enableDynamicCoupons` flag defaulting to `true` (unsafe), quote
  `price` field removed in favor of `finalPrice` (breaking Android v4.2
  and iOS v5.1), and the destructive
  `migrations/002_replace_customer_status.sql`.
- PR #2 (`fix/pricing-refactor-safe`): tax-before-discount rounding fixed,
  `enableDynamicCoupons` defaults to `false`, the quote keeps both
  `price` (deprecated) and `finalPrice`, and the additive
  `migrations/002_add_account_status.sql`.
- Regression tests for INC-291 rounding order, expired coupons, currency
  precision and flag-off behavior.

## What's next

- Connect the Forge app to a live Jira project and push real PRs from
  GitHub.
- Add rollout rehearsal with live traffic data instead of simulations.
- Expand the sample repo into a full shop (cart, checkout, invoicing,
  reporting ETL).

## Judge Quickstart Setup Instructions

1. Clone the workspace:

   ```bash
   cd /home/arnav_kulkarni/.t3/scratch/2026-12-20-https-codegeist2026-devpost-com-research-f32c16db
   ```

2. Open the GhostDeploy Forge app (manifest: `ghostdeploy/manifest.yml`,
   UI source: `ghostdeploy/static/ui/src`). Run `npm run build:ui` inside
   `ghostdeploy/static/ui` if the UI is not built.

3. Open the sample repo:

   ```bash
   cd /home/arnav_kulkarni/.t3/scratch/2026-12-20-https-codegeist2026-devpost-com-research-f32c16db
   cd sample-ecommerce-repo
   git branch -a
   git log --oneline --all
   ```

4. Run the tests on any branch:

   ```bash
   npm test
   ```

5. Push the repo and open PR #1 and PR #2 (see Part 3).

---

# Part 3: GitHub push & PR creation checklist

Do this from the directory containing `sample-ecommerce-repo`.

**Command 1 — add the remote (the repo is ready to push to `https://github.com/K11Arnav/ghostdeploy-demo-shop`):**

```bash
cd /home/arnav_kulkarni/.t3/scratch/2026-12-20-https-codegeist2026-devpost-com-research-f32c16db/sample-ecommerce-repo && git remote add origin https://github.com/K11Arnav/ghostdeploy-demo-shop.git
```

**Command 2 — push all three branches:**

```bash
git push -u origin main feat/pricing-refactor-v2 fix/pricing-refactor-safe
```

**Command 3 — create PR #1 and PR #2:**

```bash
gh pr create --repo K11Arnav/ghostdeploy-demo-shop --base main --head feat/pricing-refactor-v2 --title "PR #1: feat(pricing) discount rounding before tax (INC-291), enableDynamicCoupons flag on, quote price removed, destructive status column rename" --body "Breaking e-commerce PR: applies discount rounding before tax (INC-291 bug), adds enableDynamicCoupons defaulting to true (unsafe), removes the quote price field in favor of finalPrice (breaking Android v4.2 and iOS v5.1), and adds the destructive migrations/002_replace_customer_status.sql." && gh pr create --repo K11Arnav/ghostdeploy-demo-shop --base main --head fix/pricing-refactor-safe --title "PR #2: fix(pricing) tax-before-discount rounding, keep quote price alias, safe additive account_status migration, flag off by default" --body "Safe fix: keeps price (deprecated alias) and finalPrice in the quote, restores tax-before-discount rounding (INC-291), defaults enableDynamicCoupons to false, and adds the additive migrations/002_add_account_status.sql with regression tests for INC-291 rounding order, expired coupons, currency precision and flag-off behavior."
```

Expected result: PR #1 from `feat/pricing-refactor-v2`, PR #2 from `fix/pricing-refactor-safe`, both based on `main`.
