# Roadmap

- [x] 1. Check-back timer (code-computed, WAT, live countdown) on all results except market BUY/SELL; AI check-time text hidden when the clock shows
- [x] 2. Pending order "Valid until" cancel-by timer + EXPIRED badge (result, feed, journal via TradeCard)
- [x] 3. Auto reminders: auto-create scan_alerts at check-back time and 5 min before pending expiry; Settings switch (default ON) + profiles.auto_scan_reminders migration
- [x] 4. Binary clock: Place at / Expires with seconds countdown, missed state, OTC banner
- [x] 5. Safety layer scope: price checks only for BUY/SELL/PENDING; CONDITIONAL stays CONDITIONAL ("Armed plan — not live")
- [x] 6. Admin "Scan stats" tab: prompt version stored per scan (scan_audit.prompt_version), 14-day verdict counts, top 5 safety-downgrade reasons, market/timeframe filters

## Phase 2: Three-Free-Scan Onboarding

- [x] Inspect scan execution, entitlement, and quota logic (`scan-engine.server.ts`, `scan.functions.ts`, `free-trial.ts`, `bonus.ts`, `scan.tsx`, Supabase quota RPCs)
- [x] Enforce 3 free scans per eligible device (idempotent per-device & install-ID claim, safe legacy backfill, non-blocking shared IP telemetry, hardened guards/ACLs) (`drizzle/migrations/0014_three_free_scan_onboarding.sql`)
- [x] Add server-side usage tracking, 4th-scan blocking, and removal of client-side ad/daily-refill bypasses (`src/lib/scan-entitlement.ts`, `src/lib/scan.functions.ts`, `src/lib/scan-engine.server.ts`)
- [x] Show free-scan progress after scans 1 and 2 (`src/components/FreeTrialBanner.tsx`) and subscription paywall after scan 3 (`src/components/SubscriptionPaywall.tsx`, `src/routes/scan.tsx`) with semantic light/dark theme tokens
- [x] Preserve existing paid-user entitlements, active subscriptions, wallet credits, top-ups, and checkout pricing
- [x] Add and pass Phase 2 unit, React SSR, and PGlite SQL tests plus full TypeScript check, full sequential Vitest suite, and Vite/Nitro build (`src/lib/__tests__/three-free-scans.test.tsx`)
- [ ] Review and apply `0014_three_free_scan_onboarding.sql` to production Supabase (`kzjyvqadpmjkobjdddbk`), push to `main`, and deploy to Cloudflare
