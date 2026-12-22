# 0004. One onboarding wizard is the first-run flow of the desktop and the web app

- Status: proposed (2026-12-22, slice L7; the owner reviews it with the PR)

## Context

Slice L7 (`docs/practice/PLAN.md` 4.10) adds a full-screen onboarding wizard at the first start. Before L7, each app had its own first-run flow:

- The desktop: the setup call to action on Home and New session, and the setup dialog (`packages/ui/src/components/setup-dialog.tsx`), which opens when the learner sends a topic without models.
- The web app: `HostedOnboarding` (`apps/web/components/onboarding.tsx`, WS10), a one-screen key form that filled the three model slots with recommended models. It replaced Home and New session through the `Onboarding` slot of `@orbitutor/ui`.

The issue says that the wizard replaces or wraps the old first-run flow, so that no app has two first-run flows.

## Decision

1. One shared wizard in `packages/ui/src/components/onboarding/`, mounted once by `AppShell`, is the first-run flow of both apps.
2. The pages reuse the settings components: the Providers section (a new `groups` filter), the setup flow rendered inline (`SetupPanel`) for the model slots, and the app's phone pairing control through a new slot, `PhonePairing`. Only the desktop fills it, so only the desktop has a phone page.
3. The `Onboarding` slot and `HostedOnboarding` are removed. The web app's recommended models stay: the wizard's model slots page prefills the recommended models of the first connected provider (`firstRecommendedSlots` in `@orbitutor/core`). The learner saves them; a prefill writes nothing.
4. The setup call to action and the setup dialog stay. They are not a first-run flow: they are the gate that stops a lesson without models, for example after the learner skips the wizard.
5. The wizard stores only "done" or "skipped" for each page, in a new `onboarding` section of the settings record (`PUT /api/settings/onboarding`, strict parser). It shows by itself when nothing is saved and the model slots are not configured, or when a started wizard has a page with no status.

## Consequences

- The web app's first key now goes through the Providers section's add-provider row, not a featured-provider form. The client-side key shape check of `HostedOnboarding` is gone; the server's shape check (`PUT /api/keys`) stays and its message shows inline.
- The web app's Playwright performance test drives the wizard (`apps/web/e2e/suites/performance.spec.ts`).
- The phone wizard (L8) uses the `@orbitutor/core/onboarding` rules, but not the `onboarding` settings section: the phone is not paired at its first start, so it keeps its statuses in its own Keychain record (`apps/mobile/docs/DECISIONS.md`, D-029).
- A learner who set up models before the wizard existed does not see it. "Run setup again" in Settings opens it.
