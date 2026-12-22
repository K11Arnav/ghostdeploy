# GhostDeploy Pain Points Research

Scope: real-world developer / code reviewer / release engineer / SRE pain points in the messy gap between opening/approving a PR, merging it, deploying it, and rolling it out safely to real users in large codebases.

Method: Hacker News Algolia API, Reddit JSON, GitHub/GitLab issue trackers, engineering blogs and postmortems. All quotes below were fetched from the cited sources; nothing below is inferred or generic fluff.

Cross-references: this report sits on top of the existing GhostDeploy capabilities (three gates MERGE/DEPLOY/EXPOSE, `recomputeGates`, findings with `blocksStage`, release conditions, three rollout plans `feature-flag-canary` / `shadow-comparison` / `expand-migrate-contract`, reversibility levels, blast radius graph, Jira incident matching, one-click Jira remediation tasks).

---

## Executive summary

The single largest theme is **trust decay across the PR → merge → deploy → expose pipeline**: approvals go stale, "LGTM" rubber-stamps on huge diffs, decisions are "merged with caveats" and then forgotten at deploy time, breaking changes to downstream/mobile consumers ship silently, zombie feature flags accumulate, flaky CI masks real regressions, AI review bots cry wolf, and destructive migrations break rolling deploys. GhostDeploy already has the right skeleton (diff/contract/schema/flag detectors, gate recomputation, rollout plans, Jira integration, storage of user decisions) — the research shows exactly which existing detectors to wire into gates, and which missing checks to add.

Top 7 pain points (ranked):

1. Rubber-stamped LGTMs / approval theater on huge diffs
2. "Merged with caveats" — decisions forgotten by deploy time
3. Silent breaking changes to downstream/mobile consumers
4. Zombie feature flags & forgotten flag cleanup
5. Stale approvals after force-push / rebase
6. Flaky CI / retry loops hiding real regressions
7. Destructive DB migrations breaking rolling deploys

(AI code-review bots crying wolf is the 8th, tied with #2/#5 in frequency; it is kept as a cross-cutting note because it is the cheapest to fix and the most demo-able.)

---

## PP1 — Rubber-stamped LGTMs / approval theater on huge diffs

### Real-world evidence
- Ionwarp, "Code Review Terms: Nit, PTAL, LGTM, SGTM, WIP Explained": *"A one-minute LGTM on a 2,000-line diff is usually one."* — https://ionwarp.com/for/github-branch-protection
- Keypup, "The LGTM Problem: Why Oversized Pull Requests Get Rubber-Stamped": *"almost half of those oversized pull requests were approved and merged without a single comment. Most review effort goes to small changes while most of the risk ships through the large ones."* — https://keypup.io/blog/lgtm-problem-oversized-pull-requests-rubber-stamp-reviews
- HappyMonkey (2026 study across 22,000 developers): *"31% more pull requests merging with no review at all"*, *"median PR review time up 441%"*, *"PR size up 154%"* — https://happymonkey.ai/posts/lgtm-zero-humans
- Reddit r/ExperiencedDevs: *"opens an 800-line PR touching a dozen files, and within minutes there's an approval with 'LGTM' and nothing else. No comments, no questions, no engagement with the changes."* — https://reddit.com/r/ExperiencedDevs/comments/1rv1ut2/
- Busfactor, "Rubber-Stamp Reviews: Spotting Approval Theater": *"The defining feature is that the approval doesn't [read the change]."* — https://busfactor.tech/blog/rubber-stamp-code-reviews

### GhostDeploy feature: **Review-Depth Gate (RIG)**
A rule that fails the MERGE gate when a PR's diff is too large relative to the review depth actually present (review comments / issue comments), forcing real engagement before merge.

### Build plan (Forge + GitHub + Jira stack)
- `ghostdeploy/src/analyzer/github.ts` already returns per-file `additions`/`deletions` (GhFile → ChangedFileSummary) and review comments (toReviewExcerpt). Compute total diff lines in the engine from `report.pr.additions + report.pr.deletions` and changed-file count.
- `ghostdeploy/src/analyzer/engine.ts`: add a detector (near `buildFindings`, ~line 656) that produces a `Finding` with a new category (e.g. `review-depth`), `severity: 'high'`, `blocksStage: 'MERGE'`, evidence = diff stat summary; it flows into `recomputeGates` (engine.ts:1698), which already blocks a stage when a finding is `SEVERITY_BLOCKING` (critical/high).
- Wire to UI: `ghostdeploy/static/ui/src/components/GateBanner.tsx` (MERGE status red) and `ReportTabs.tsx` FindingsTab. One-click Jira task via existing `createJiraTask` resolver in `ghostdeploy/src/index.ts` (create a task "Add review depth for <PR title>").

## PP2 — "Merged with caveats" — decisions forgotten by deploy time

### Real-world evidence
- ClawXiv paper (failure-mode taxonomy for AI-assisted dev): failure modes include *"Merged with caveats"*, *"Ignored under pressure"*, *"Bypassed with suppression"* — https://clawxiv.org/api/pdf/clawxiv.2604.00011
- minimumCD docs, "Deployment and Release Problems": *"Each deployment was treated as a one-time event. Records were not kept because nobody expected to need them."* — https://beyond.minimumcd.org/_print/docs/symptoms/deployment
- This repo's own `pr-case.md`: *"The discussion documents an intention. It does not establish whether the fix subsequently shipped."* — https://github.com/K11Arnav/ghostdeploy-demo-shop (see `pr-case.md` in workspace)

### GhostDeploy feature: **Decision Ledger / caveat tracking**
Every review comment / condition that is not satisfied must produce a tracked, owned, deadline-bound item; nothing is forgotten because it lives in the report + Jira.

### Build plan
- `ghostdeploy/src/analyzer/engine.ts` `buildConditions` (line 839) already derives conditions from review comments with `owner`, `blocksStage`, `scopeLimit`, `sourceQuote` (see `deriveReviewCondition`, line 464). Add an `expiry`/`dueAt` field to `ReleaseCondition` (types.ts) and a `recomputeGates` rule: unsatisfied condition with `dueAt` in the past → stage blocked.
- `ghostdeploy/src/jira/client.ts` `createRemediationIssue` creates the Jira task from a condition/finding (one-click via `createJiraTask` in `ghostdeploy/src/index.ts`). Persist condition state via `ghostdeploy/src/storage/store.ts` (`buildStoredState`, `applyStoredUserState`).

## PP3 — Silent breaking changes to downstream/mobile consumers

### Real-world evidence
- Kognita, "API Contract Changes Break More Than the Team That Made Them": *"The analytics team had no idea the field changed. They were not in the PR review. The field was still in the response, just always null. Nobody threw an error."* — https://kognita.co/blog/api-contract-changes-break-more-than-you-think
- ComputingSeries, "FM8 — The Silent Breaking Change That Took Down Production": *"Nobody made an alarm ring. Nobody rolled anything back. The producer changed the contract. The consumer kept running."* — https://computingseries.com/blog/fm8-the-silent-breaking-change-that-took-down-production
- GeekChamp, "Preventing Silent API Breaking Changes": *"Silent API breakage usually means the producer never wrote down what consumers depend on, so nobody could tell that a change was breaking."* — https://geekchamp.com/we-got-burned-by-silent-api-changes-twice-this-year-how-do-you-handle-this
- This repo's own seeded incident INC-314 (Android v4.2 / iOS v5.1): *"A quote API refactor renamed the price field without a compatibility window. Android v4.2 and iOS v5.1 clients parsed a missing price field as undefined and crashed at checkout for 18% of mobile sessions until a hotfix restored the old field."* — `ghostdeploy/src/jira/client.ts` (DEMO_INCIDENTS)
- apim.one, "The breaking change that does not say its name"

### GhostDeploy feature: **Contract Watchlist / consumer impact detection**
Extend the existing API-contract detector so removed/renamed fields are checked against known consumer contract files (service graph clients from `github.ts`, sample repo `clients/mobile-contract.json`).

### Build plan
- `ghostdeploy/src/analyzer/engine.ts` `detectBreakingApiChanges` (line 186) already computes removed/renamed fields and takes `clients`. Extend it to compare removed field names against consumer contract files (fetch contract files via service-graph manifest in `github.ts:301`) and emit an `api-contract` finding listing `affectedClients`, `confidence: 'high'`, `blocksStage` per gate policy, plus a required regression check (`requiredRegressionCheck` helper, engine.ts:558).
- Blast radius: `buildBlastRadius` (engine.ts:1012) edges from changed services to client nodes.
- Jira: incident matching (`searchProjectIncidents`) will link the new finding to the historical INC-314-style incidents; one-click task via `createJiraTask`.

## PP4 — Zombie feature flags & forgotten flag cleanup

### Real-world evidence
- dev.to/avlcodemonkey, "Feature Flag Pitfalls: How to Turn Your Codebase Into a Haunted House": *"Zombie Flags. A zombie flag is a flag that should have been deleted months ago but ..."* — https://dev.to/avlcodemonkey-industries/feature-flag-pitfalls-how-to-turn-your-codebase-into-a-haunted-house-1b1m
- Docusign, "From Expired Flag to Merged PR: How We Built Vulture to Automate Code Cleanup": *"Every mature codebase accumulates dead code: expired feature flags, unreachable branches, logic that shipped years ago and never got cleaned up."* — https://docusign.com/blog/from-expired-flag-to-merged-pr-how-we-built-vulture-to-automate-code-cleanup
- HN (Mikado method thread): *"long lived feature flags that are never cleaned up (which usually cause zombie or partially dead code)"* and *"No tool you have will solve that, whoever owns the product team time allocation needs to be onboard with the idea of cleaning up old code."* — https://news.ycombinator.com/item?id=36667469
- Atticus Li, "Zombie Experiments: The Feature-Flag Debt Nobody Owns"

### GhostDeploy feature: **Flag Lifecycle Audit (FLA)**
Detect flags that are introduced or left behind without a cleanup plan, and force a cleanup condition into the rollout plan.

### Build plan
- `ghostdeploy/src/analyzer/engine.ts` `detectFeatureFlag` (line 345) already extracts flag key, default-off, and consumer files. Add a check: flag whose consumer files are removed/changed in the same PR (dead branch) → `feature-flag` finding with `owner`, recommendation "delete flag + remove dead branch", and a release condition requiring cleanup in the final rollout stage (plan step 4 "Full rollout and flag cleanup" already exists in `buildRolloutPlans`, engine.ts:1290).
- Also flag flags present in the manifest but with no blast-radius consumer (unused).

## PP5 — Stale approvals after force-push / rebase

### Real-world evidence
- GitLab issue #942: *"MR approvals don't get cleared when using the rebase button."* — https://gitlab.com/gitlab-org/gitlab/-/issues/942
- GitHub community discussion #54493: *"'Dismiss stale pull request approvals when new commits are pushed' stopped working"* — https://github.com/orgs/community/discussions/54493
- safeguard.sh: triggers include *"a new push, using the Update branch action, or a related merge into the target branch"* and *"Changes to the merge base can also invalidate them."* — https://safeguard.sh/resources/blog/dismiss-stale-approvals-what-it-protects
- gajae-code issue: *"Exact-head PR gate accepts a stale approval re-bound by force-push: verify-pr-verdict never checks review submitted_at"* — https://github.com/Yeachan-Heo/gajae-code/issues/5692

### GhostDeploy feature: **Approval Freshness Check (AFC)**
An approving review whose commit is not the current head SHA must be treated as stale: MERGE is blocked until a fresh approval exists for the new head.

### Build plan
- `ghostdeploy/src/analyzer/github.ts` `GhReview` already has `submitted_at`; fetch review `commit_id`/`submitted_at` vs `PullRequestSummary.headSha` (from GhPullRequest `head.sha`). In `fetchPrSnapshot`/`resolvePullRequestSnapshot`, attach each review's commit SHA.
- `ghostdeploy/src/analyzer/engine.ts` `recomputeGates` (line 1698): add rule — if an approval exists but its commit ≠ current headSha → merge gate BLOCKED with reason "stale approval: re-review required".
- `ghostdeploy/src/storage/store.ts`: stored user decisions are keyed only on `prUrl` (`applyStoredUserState` matches `stored.prUrl !== report.prUrl`). Add `headSha` to `StoredWorkspaceState` and invalidate stored condition decisions when headSha changes, so re-analysis re-derives conditions (version bump in `version !== 1` check).

## PP6 — Flaky CI / retry loops hiding real regressions

### Real-world evidence
- dev.to/techdevfun, "Your CI is green. Your tests might be lying.": a failing test *"can make a passing test pass without fixing the code: delete the failing test, wrap the assertion in a retry loop, swallow the..."* — https://dev.to/techdevfun/your-ci-is-green-your-tests-might-be-lying-43af
- devops.com, "Your CI Retries are Hiding Real Bugs": *"At two retries, 38 of the 5,000 buggy builds went red. In 981 of the 4,962 green ones, about one in five, the report flagged the roundtrip test."* — https://devops.com/your-ci-retries-are-hiding-real-bugs
- flakyguard: *"This works until a real regression hides behind a 'probably flaky' failure and ships to production."* — https://flakyguard.com/blog/how-to-quarantine-flaky-tests
- anton.qa: *"a retried pass as a bug report. It opens a ticket. It never closes one."* — https://anton.qa/blog/posts/test-retries-hide-real-bugs
- Mergify (Jest docs): retry patterns turn *"real bug"* into green — https://mergify.com/learn/flaky-tests/jest.md

### GhostDeploy feature: **Flaky-Test Signal Integrity (FTS)**
Detect checks that ran multiple times on the same head SHA with mixed conclusions (fail then pass) and surface them as flaky findings, not as green CI.

### Build plan
- `ghostdeploy/src/analyzer/github.ts` `summarizeChecks` (line 161) and `GhCheckRun` (line 105) already receive check runs. Group check runs by name + head SHA; if a check has both failing and succeeding attempts for the same SHA → emit a `test-gap` finding ("flaky test", evidence = check run URLs) with recommendation "quarantine or fix", and do not count the retry-green as satisfying CI requirements.
- Checklist items (engine) get a distinct `warn`/`fail` status so the report shows the signal, not a silent green.

## PP7 — Destructive DB migrations breaking rolling deploys

### Real-world evidence
- Albatross Finch, "Database Migration Planning": destructive changes *"break the old application version the moment they are applied, because the old code expects the ..."* — https://albatrossfinch.com/blog/database-migration-planning
- Batunet, "Zero-Downtime Database Migrations": *"A destructive change — a dropped column, a deleted table — is a one-way street. You can correct forward, but not backward."* — https://batunet.com/en/knowledge/databases/zero-downtime-database-migrations
- Schemasmith: *"A broken migration with no recovery plan turns a brief deployment into an extended outage."* — https://schemasmith.com/guides/zero-downtime-database-migrations.html

### GhostDeploy feature: **Destructive Migration Guard (DMG)**
`detectSchemaChanges` (engine.ts:261) already detects `DROP COLUMN`, `DROP TABLE`, `TRUNCATE`, `RENAME COLUMN` and flags `destructive: true`. Add a gate rule: destructive schema change requires the `expand-migrate-contract` rollout plan and blocks the DEPLOY stage until it is selected and rehearsed.

### Build plan
- `ghostdeploy/src/analyzer/engine.ts` `detectSchemaChanges` (line 261) + `computeReversibility` (line 1955) already yield `schema.destructive` and reversibility `irreversible-data` for destructive changes.
- In `buildRolloutPlans` (line 1290) the `expand-migrate-contract` plan already scores higher when `hasSchema`/`hasBreaking`; enforce: if `ctx.schema?.destructive` and no `expand-migrate-contract` plan selected → DEPLOY gate BLOCKED with reason.
- Sample repo `sample-ecommerce-repo/migrations/001_initial_schema.sql` is the fixture for a demo destructive change.

## Cross-cutting note: "merged with caveats" (8th theme)

Frequency is high (see ClawXiv taxonomy) and it overlaps PP1/PP2/PP5. The general GhostDeploy answer is the Decision Ledger (PP2) + gate recomputation on every push (stale approval check, PP5) + blast radius + Jira tasks. This is prioritized as Bucket B roadmap (feature: "Caveat Ledger").

---

# Prioritized buckets

## Bucket A — High-Impact Quick Wins (15–30 min each, buildable tonight)

Each is a small, additive change reusing existing engine/github/jira/storage/UI seams.

| # | Feature | Pain | Est. | Where |
|---|---------|------|------|-------|
| A1 | Review-Depth Gate (RIG) | PP1 | 15–30 min | engine.ts (diff stat + finding), github.ts (diff stats), GateBanner.tsx, index.ts createJiraTask |
| A2 | Approval Freshness Check (AFC) | PP5 | 15–30 min | github.ts (review commit vs headSha), engine.ts recomputeGates, storage/store.ts (headSha invalidation) |
| A3 | Flaky-Test Signal Integrity (FTS) | PP6 | 15–30 min | github.ts (group check runs by SHA), engine.ts (test-gap finding + checklist) |
| A4 | Destructive Migration Guard (DMG) | PP7 | 15–30 min | engine.ts (schema.destructive already computed), recomputeGates, RolloutPanel.tsx (plan selection) |
| A5 | Review Noise Triage (RNT) | PP6 (bots) | 15–30 min | engine.ts deriveReviewCondition/buildConditions (comment classification), DiffTab.tsx |

Why these first: they only add rules on data already fetched (diff stats, check runs, review comments, schema statements), they directly change gate outcomes (BLOCKED vs ALLOWED), and each can be demonstrated on the sample repo / seeded PRs tonight.

## Bucket B — High-Value Roadmap Features (cleanly includable in "What's Next")

| # | Feature | Pain | Why roadmap |
|---|---------|------|-------------|
| B1 | Contract Watchlist / consumer impact detection | PP3 | Needs contract-file ingestion (service graph, mobile-contract.json) + blast radius edges; higher effort, biggest demo value |
| B2 | Flag Lifecycle Audit (FLA) | PP4 | Needs flag registry across repo + cleanup conditions; pairs with existing rollout plan step 4 |
| B3 | Decision Ledger (caveat tracking with due dates) | PP2 | Cross-cutting; adds expiry/dueAt to ReleaseCondition and Jira task automation |
| B4 | "Merged with caveats" detection (cross-cutting) | PP2 | Automated check that unsatisfied/undated conditions exist at deploy time |

Suggested "What's Next" copy: "GhostDeploy currently ships the merge/deploy/expose gates. Next: contract watchlist, flag lifecycle audit, decision ledger with due dates, and approval freshness — the missing trust layer between PR and deploy."

---

## Key file map

- `ghostdeploy/src/analyzer/engine.ts` — diff/patch parsing, breaking API change detection (L186), schema change detection (L261), pricing/flag detection (L345), review-comment → condition derivation (L464), findings (L656), conditions (L839), blast radius (L1012), rollout plans (L1290), gate recomputation (L1698), reversibility (L1955), `analyzePullRequest` (L1973).
- `ghostdeploy/src/analyzer/github.ts` — PR snapshot, files, reviews, issue comments, check runs (summarizeChecks L161), service graph manifest (L301).
- `ghostdeploy/src/jira/client.ts` — Jira context, incident search, `createRemediationIssue`, seeded demo incidents (INC-291 pricing, INC-314 Android quote crash, INC-328 dashboard flag/500 toast storm).
- `ghostdeploy/src/storage/store.ts` — persisted workspace state, user decision re-application.
- `ghostdeploy/src/index.ts` — resolver actions: analyzePr, toggleCondition, addCondition, selectRolloutPlan, createJiraTask, seedDemoIncidents.
- `ghostdeploy/static/ui/src/components/` — GateBanner, BlastRadiusGraph, ConditionsPanel, RolloutPanel, ReportTabs (Findings/Incidents/Diff tabs).
