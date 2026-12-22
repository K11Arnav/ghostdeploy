# Codegeist 2026 — Submission Checklist (verified 2026-12-22)

Sources (official): [Overview](https://codegeist2026.devpost.com/), [Rules](https://codegeist2026.devpost.com/rules), [Dates](https://codegeist2026.devpost.com/details/dates), [Resources](https://codegeist2026.devpost.com/resources), [Forge sharing/distribution](https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app).

## 1) Exact hard deadline (VERIFIED)
- **Devpost submission closes: Tue Dec 22, 2026 @ 12:00 PM Pacific Time (PST, UTC-8).**
- **IST equivalent: Wed Dec 23, 2026 @ 1:30 AM IST (UTC+5:30).** (12:00 PM PST + 13h30m = 01:30 AM next day IST.)
- Same cutoff for **Registration** and **Submission** (Rules §1 / Dates page). Do not cut it close: Devpost upload/submit can lag.
- Judging: Jan 5, 2027 1:00 PM PT – Feb 3, 2027 5:00 PM PT. Winners announced on/around Feb 15, 2027 9:00 AM PT.

## 2) Mandatory Devpost deliverables (every one)

| Deliverable | Requirement (hard) | Notes / evidence |
|---|---|---|
| **Working Forge installation link** | REQUIRED. Must let judges install & test on their Atlassian site. Provide access + all necessary instructions. | Create via Forge distribution: deploy to **production** (`forge deploy -e production` / promote), then Dev Console → **Distribution** → Edit → set **Sharing** (or Sharing within org, but Sharing is safest for judges) → copy installation link. Follow https://developer.atlassian.com/platform/forge/distribute-your-apps/#start-sharing-your-app |
| **Forge sharing enabled on production app** | REQUIRED for install-link path. App must be deployed to production and distribution enabled. | "Not sharing" = only contributors can install. Apps already submitted for Marketplace listing / with license in manifest cannot be shared via install link (would need unlicensed copy) — **not our case**. |
| **Demo video (public)** | REQUIRED. Must show project functioning on the device/platform it was built for. Uploaded to **YouTube** (or other platform per form, but rules state YouTube) and **publicly visible**. Link provided on submission form. | **Max length: < 5 minutes.** "Judges are not required to watch beyond five minutes." No 3rd-party trademarks/copyrighted music/material without permission. |
| **Text description / features & functionality** | REQUIRED. Explain features and functionality of the project. | Make it judge-friendly: problem, who it's for, what it does, how it uses Forge/Atlassian data. |
| **How it meets technology requirement** | REQUIRED. Explain how project meets main tech requirement. | Must be built on **Atlassian Forge** and integrate with **>=1** of: Jira, Confluence, Jira Service Management, Bitbucket, Teamwork Graph, Rovo. |
| **Category selection** | REQUIRED. Select the Category submitted into. | One of: Apps for Software Teams / Apps for Business Teams / Apps for Specialized Industries. |
| **Testing/setup instructions** | REQUIRED. "Include all necessary instructions to get the app working properly in a judges environment. Detailed instructions must be provided for all configuration steps that must be taken, and any integrations that must be installed and configured." | Include: install link, what Atlassian products/site type needed, permissions/scopes meaning, how to create sample data, step-by-step demo path, any external accounts/tokens needed (avoid if possible), known limits. |
| **Screenshots/images** | NOT explicitly listed as mandatory in Rules text; Devpost form may accept images. | Safe to include 2-4 screenshots in Devpost gallery + README; not a stated disqualifier, but helps Design/Presentation. |
| **Public GitHub/source repo** | NOT required by rules. (Rules say "built with required developer tools..." and submission = install link + video + description + instructions + category/bonus writeup.) | Optional unless you want it. If shared, keep it clean; do not expose secrets. IP remains yours. |
| **Forge App ID / manifest / Forge module** | REQUIRED for the build itself. Project must run on Atlassian Forge. New/existing projects must be rebuilt/updated on Forge during contest period and **must have a Forge manifest file and include at least one Forge module**. | Our `forge-app/manifest.yml`: **App ID** `ari:cloud:ecosystem::app/f2e11f3a-791b-4800-a185-cf9bc18a14a4`; runtime `nodejs22.x`; modules present: `jira:issuePanel` (`ghostdeploy-issue-panel`), `jira:projectPage` (`ghostdeploy-project-page`), `rovo:agent` (`ghostdeploy-rovo-agent`: "GhostDeploy Release Reviewer"), 3 `action` modules (`rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`), and function resolvers (`resolver`, `rovoAnalyzePrFn`, `rovoGetGatesFn`, `rovoCreateTaskFn`). ✅ Meets "Forge manifest + >=1 Forge module". |
| **Language** | English, or provide English translation of demo video, text description, testing instructions, and all other submitted materials. |  |

## 3) Eligibility & category/bonus-prize rules (checked against our manifest)

### Eligibility (Rules §3)
- Entrant: individual of majority age, team, or organization. One representative submits for team/org.
- NOT eligible: residents/orgs in restricted countries/regions (incl. Brazil, Quebec, Russia, Belarus, Crimea, Cuba, Iran, North Korea, Syria, Sudan, Myanmar, OFAC-designated, etc.); SDN/denied parties; Sponsor/Devpost/Promo entities, their employees/agents/immediate household; judges/their employers; affiliates; conflicts of interest.
- Financial/preferential support from Sponsor/Admin before end of submission period => disqualifying conflict.

### Category fit
- **Best fit: Apps for Software Teams** ("Give dev teams the context to ship with confidence... deployment awareness... issue triage..."). GhostDeploy = deployment-risk awareness in Jira. ✅
- Also defensible only if reframed, but don't dilute; pick Software Teams as primary.

### Required platform/capability integration
- Must integrate with **>=1** of: Jira, Confluence, Jira Service Management, Bitbucket, Teamwork Graph, Rovo.  
- GhostDeploy manifest (`forge-app/manifest.yml`) uses **Jira modules** (`jira:issuePanel`, `jira:projectPage`), **Rovo modules** (`rovo:agent` + 3 `action` modules), and scopes `read:jira-work`, `write:jira-work`, `storage:app`. ✅ Clearly qualifies.

### Bonus prize eligibility (our manifest vs. criteria)

| Bonus prize | Requirement | GhostDeploy status | Action |
|---|---|---|---|
| **Best Agents - Rovo/Assignable agents** ($1.5k x6) | Forge app including `rovo:agent` module, `rovo:agentConnector` module, or reusable `rovo:skill`/`rovo:action` modules other agents can invoke. | **YES (eligible once deployed to production & demoed in video).** `forge-app/manifest.yml` includes `rovo:agent` (`ghostdeploy-rovo-agent`: "GhostDeploy Release Reviewer") and 3 `action` modules (`rovo-analyze-pr`, `rovo-get-gates`, `rovo-create-task`). | **Claim** once deployed to production and demonstrated in the demo video. |
| **Best app with Atlassian MCP** ($1.5k x6) | Forge app exposes tools via Atlassian MCP server using `rovo:mcp` module (optionally combined with open-source skill.md). | **NO.** No `rovo:mcp` module. | Do **NOT** claim. |
| **Best apps with Teamwork Graph integration** ($1.5k x6) | Connects data into graph and/or consumes data from Teamwork Graph API. | **NO evidence in manifest/code.** No Teamwork Graph connector/API usage indicated. | Do **NOT** claim. |
| **Best Marketplace published app** ($1.5k x6) | Published to Marketplace OR submitted for listing. Provide listing link or Marketplace review ticket. | **NO (unless we actually submit/list).** | Only claim if we submit/list and can provide link/ticket. Note: apps submitted for listing / licensed in manifest cannot be shared via install link — conflicts with required judge install link flow unless handled carefully (use unlicensed copy for judging). Avoid. |
| **Runs on Atlassian** | Not a Codegeist 2026 bonus prize on the official rules/resources pages. | N/A. | Do not mention as a Codegeist prize. (RoA is a separate program/badge; not requested/required here.) |

**Rule:** Same submission can win up to **one Grand Prize + one Bonus Prize**. You can submit multiple unique projects, but only one Participation Prize per entrant. Participation prize = first 300 eligible submissions (max 4/team) while supplies last.

## 4) Judging criteria & exact weights (Stage 2; equal weight)

All eligible submissions pass Stage 1 (pass/fail: fits theme + reasonably applies required APIs/SDKs). Stage 2 scores:

| Criterion | Weight | What judges look for | What to emphasize in demo/writeup |
|---|---:|---|---|
| **Technological Implementation** | 20% | "Genuine, working, non-trivial implementation when tested, not just a shallow wrapper or a single hardcoded demo path." | Live install on clean site; real Jira data flow; GitHub fetch/analysis; storage; multiple UI states; no fake hardcoded-only path. |
| **Design** | 20% | "Complete, coherent product experience — not just a technical proof of concept." | Clear Jira issue panel + project page UX; loading/empty/error states; actionable output; polished copy/layout. |
| **Potential Impact** | 20% | "Credible, specific case for solving a real problem for a real audience — and does the solution actually address that problem based on what's demonstrated?" | Target software teams shipping risky changes; show concrete deployment-risk decision prevented; quantify pain (incidents, rollbacks, unclear blast radius). |
| **Innovation/Idea** | 20% | "How creative and novel is the concept and does the project differ from existing concepts?" | "Deployment ghost/safety check" angle inside Jira issue context; why it's different from generic CI badges. |
| **Presentation** | 20% | "Does the video clearly demonstrate the project working end-to-end? Does the pitch communicate what problem is solved, who it's for, and why it matters? Is the overall presentation easy to follow?" | <5 min, crisp narration/captions, end-to-end demo, problem→demo→impact→tech, readable UI, public YouTube link. |

Tie-break: highest Technological Implementation, then Design, then Potential Impact, then Innovation/Idea, then judges vote.

## 5) Top disqualification / rejection traps

1. **Missed deadline** — submit before **Dec 22, 2026 12:00 PM PT / Dec 23, 2026 1:30 AM IST**. No changes after submission period (except limited IP/PII fix at Sponsor/Devpost discretion).
2. **No working install link / not installable by judges** — must be deployed to production and shared properly. "Not sharing" blocks judges. If set to "Sharing within organization", judges outside your org may be blocked; prefer **Sharing** for hackathon judging.
3. **Forgot to deploy production / wrong app version** — install link points to production app; stale build = broken demo.
4. **Video not public** — must be publicly visible (YouTube link). Private/unlisted-with-access-issues = easy rejection/judging failure.
5. **Video over 5 minutes** — judges not required to watch beyond 5:00.
6. **No end-to-end demo / hardcoded smoke-only app** — hurts Stage 1 viability and Stage 2 Implementation/Presentation scores.
7. **Missing judge setup instructions** — judges must be able to get app working; include config steps, integrations, sample data, expected outcome.
8. **Not actually Forge / missing manifest+module (for existing projects)** — must run on Forge; existing work must be updated/rebuilt on Forge during contest period with Forge manifest + >=1 Forge module.
9. **Doesn't integrate required Atlassian product/capability** — must integrate with >=1 of Jira/Confluence/JSM/Bitbucket/Teamwork Graph/Rovo.
10. **Wrong/unsupported bonus-prize claims** — claiming Rovo/MCP/Teamwork Graph/Marketplace without meeting module/listing evidence wastes credibility. (Marketplace-claimed apps also create install-link/licensing friction.)
11. **Third-party IP/music/unauthorized data in video or app** — must have rights; no trademarks/copyright violations.
12. **English missing** — non-English materials need English translations (video/description/testing instructions/all submitted materials).
13. **Not original / not owned / support conflict** — must be entrant's original work; no prior Sponsor/Admin financial/preferential support creating conflict.
14. **Broken functionality / can't reproduce** — if judges can't install or it doesn't function as depicted, it's effectively dead.
15. **Submission not substantially different from entrant's other submissions** — duplicate/re-skinned entries can be rejected.

## Quick pre-submit gate (do this in order)
- [ ] `forge deploy -e production` succeeds; app works on a clean test site.
- [ ] Distribution = **Sharing** (or confirm judge access); installation link opens and installs.
- [ ] Test install using a second/different Atlassian site/account (Rules/Resources recommend this).
- [ ] Demo video <5:00, public YouTube, shows real end-to-end flow.
- [ ] Devpost fields complete: title, description, category (Software Teams), tech explanation, install link, test instructions, video link, bonus-prize writeup only if truly eligible.
- [ ] Sample data/setup path takes judges < a few minutes.
- [ ] Submit before **Dec 22 12:00 PM PT / Dec 23 1:30 AM IST**.
