# ghostdeploy-demo-shop

Live demo repository for **GhostDeploy** (Codegeist 2026). It is a realistic,
multi-service e-commerce shop ("NimbusMart") that GhostDeploy analyzes with
pre-merge intelligence: blast radius, gate decisions, rollout rehearsal and
conditional approval tracking.

This repository is the fixture for the GhostDeploy demo: it contains a clean
baseline on `main`, a breaking-change PR branch (`feat/pricing-refactor-v2`)
and a safe-fix branch (`fix/pricing-refactor-safe`).

## Services

| Service | Owner | Paths | Consumed by |
| --- | --- | --- | --- |
| `pricing-engine` | Checkout Team | `services/pricing/**` | `checkout-api`, `cart-service`, `subscription-renewals` |
| `checkout-api` | Checkout Team | `services/checkout/**` | `checkout-web`, `android-app-v4.2`, `ios-app-v5.1`, `invoice-worker` |
| `account-db` | Platform Data Team | `migrations/**` | `checkout-api`, `subscription-renewals`, `reporting-etl` |

Clients/workers: `checkout-web`, `android-app-v4.2`, `ios-app-v5.1`,
`cart-service`, `subscription-renewals`, `invoice-worker`, `reporting-etl`.

The manifest lives in [`.ghostdeploy.json`](.ghostdeploy.json).

## Layout

```
.ghostdeploy.json            service/owner/consumer/path manifest
clients/mobile-contract.json mobile contracts (Android v4.2, iOS v5.1)
migrations/001_initial_schema.sql   initial schema (customers.customer_status)
services/pricing/            pricing engine (calculatePrice)
services/checkout/          checkout quote controller
services/subscriptions/     monthly renewal job
```

## Run the tests

```bash
npm test
```

Node >= 22.6 is required for TypeScript type stripping.
