# @orbitutor/server

The shared Node app layer of the OrbiTutor apps (`apps/desktop`, `apps/web`, and the phone's lesson engine in `apps/mobile`, ADR 0002), shipped as TypeScript source: the agent and its tools, the server services, the fs stores, the route handlers (`src/routes/**` plus `routes.json`), the prompts, the plugin host and the Core plugins (`plugins/`, `core-plugins.json`), and the shared Next config (`next-config.ts`).

- **What belongs here:** Node code both apps run. Code only one app needs (Electron, the phone gateway, auto-update, Claude Code, subscriptions; sign-in, leases, Postgres, encryption, uploads) stays in that app.
- **Boundaries:** never import an app (`orbitutor`, `@orbitutor/web`) and never read an app mode (`ORBITUTOR_HOSTED`). Depends on `@orbitutor/core` only among the workspaces. Lint enforces it (`scripts/eslint-package-boundaries.mjs`).
- **Hooks:** where the apps need different behaviour, add a hook whose default is today's desktop behaviour, and document it in `HOOKS.md`. Apps install hooks once, at boot.
- **Routes:** a new route is a handler module in `src/routes/` plus its entry in `routes.json`. Each app then includes or excludes it in its `mounts.json` and regenerates its mounts (`npm run mount-routes -w <app>`); the web app also classifies it in `apps/web/e2e/isolation/route-cases.ts`.
- **Paths:** files opened at run time resolve from this package (`src/resources.ts`), never from `process.cwd()`. New ones need a tracing entry in `next-config.ts`.
- **Imports:** inside the package, `#server/<path>`; from outside, `@orbitutor/server/<path>`. Test helpers are on `@orbitutor/server/testing/<path>`.
- **Checks:** `npx turbo run typecheck lint test --filter=@orbitutor/server`. The desktop, the web app and the phone build on this package: CI on the pull request runs their checks. To run them here, add `--filter=orbitutor --filter=@orbitutor/web --filter=orbitutor-mobile`.
