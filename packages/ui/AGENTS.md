# @orbitutor/ui

The shared React app layer of the OrbiTutor apps (`apps/desktop`, `apps/web`), shipped as TypeScript source: the components, the page bodies (`src/pages/`, mounted by each app's thin `app/**/page.tsx`), the hooks and client lib, the providers (`src/providers.tsx`), the styles and tokens (`src/styles.css`) and the shared static files (`public/`).

- **What belongs here:** React code both apps render. UI only one app needs (the desktop's update banner or Claude Code settings; the web app's sign-in and account menu) stays in that app and reaches shared pages through the slots. The first-run wizard is shared (`src/components/onboarding/`, ADR 0004); an app adds a page only through a slot, for example `PhonePairing`.
- **Boundaries:** never import an app, and import `@orbitutor/server` for types only (`import type`). Lint enforces it (`scripts/eslint-package-boundaries.mjs`); pure code both sides run belongs in `@orbitutor/core`.
- **Facts and slots:** app differences come in as `AppFacts` and slots through the providers, never as a mode check. They are documented in `packages/server/HOOKS.md` ("UI facts and slots").
- **Static files:** `public/` is the source of truth. Each app copies it into its own `public/` before dev and build (`scripts/sync-public.mjs`, `npm run public:check -w <app>` checks the copies).
- **Imports:** inside the package, `#ui/<path>`; from outside, `@orbitutor/ui/<path>`.
- **Checks:** `npx turbo run typecheck lint test --filter=@orbitutor/ui`. The desktop and the web app build on this package: CI on the pull request runs their checks. To run them here, add `--filter=orbitutor --filter=@orbitutor/web`.
