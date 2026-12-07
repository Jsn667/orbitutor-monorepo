# Spike: fly-replay with per-user leases (WS3)

Verdict: no blocker. Sources: https://docs.fly.io/networking/dynamic-request-routing, https://docs.fly.io/reference/configuration, https://docs.fly.io/blueprints/long-running-tasks.

## Required changes to the plan

- **Bodies over 1 MB cannot be replayed** (Fly docs; the proxy holds a body for only about 3 s). Notes import and chat images use presigned R2 PUTs, then a small JSON POST with the object key (WS6).
- **Next 16 drains and truncates bodies in `proxy.ts`.** For any non-GET request matched by `proxy.ts`, next@16.4.6 buffers the body and truncates it above 10 MB (`next/dist/server/body-streams.js`, `next-server.js:1227`). Upload routes must stay out of the `proxy.ts` matcher (WS1).
- **Leases carry a `boot_id`** (random per process) next to `machine_id`. Rolling deploys keep the same `FLY_MACHINE_ID` with empty memory, so a lease holding our machine ID but a different `boot_id` counts as stale (WS3).

## Parameters

- Replay header: `fly-replay: instance=<id>;timeout=5s;fallback=force_self`. At most one replay per request. When the request carries `fly-replay-src` or `fly-replay-failed`, re-read the lease uncached: claim it if expired, otherwise return 503 with `Retry-After: 2`. Never steal an unexpired lease.
- The ownership check on a non-owner must be fast: a 5 s in-memory cache, then one indexed query. No other slow work before the replay.
- Lease: TTL 30 s, renewed every 10 s, compared against database `now()`. The owner fences itself (stops serving the user) if its last successful renewal is older than 20 s. Epoch check on every write transaction.
- SSE: send a `: ping` comment every 15 s, set `Cache-Control: no-cache, no-transform` and `http_options.idle_timeout = 300`, and have clients reconnect with `Last-Event-ID`.
- Optional optimisation: the owner returns `x-orbitutor-instance`, and the client sends `fly-force-instance-id`; on a proxy error or 421 the client retries once without it.
- fly.toml: `kill_signal = "SIGTERM"`, `kill_timeout` 120–300 s (max 300), `auto_stop_machines = "off"`, `min_machines_running = 2`, concurrency `type = "requests"`, a healthz check.
- SIGTERM sequence: refuse new turns → wait for running turns (up to `kill_timeout` minus a margin) → flush → release leases (`expires_at = now()`) → send SSE clients a reconnect event and close.

## The WS13 replay router must emulate

- A 502 for replayed bodies over 1 MB.
- The `fly-replay-src` header on replayed requests.
- `fly-replay-failed` sent back to the origin machine when fallback applies.
- A cap of 10 replays per request.

## Still to measure on real Fly (staging)

- The error returned when `instance=` targets a stopped machine.
- The real body limit (1 MB documented vs about 10 MB reported by Fly staff).
- SSE delivery delay through a replay.
