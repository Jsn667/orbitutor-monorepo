# App hooks of `@orbitutor/server` and `@orbitutor/ui`

The shared packages contain no app modes. Where an app needs different
behaviour, the package exposes a hook with **today's desktop behaviour as the
default**; an app installs its own implementation **once, at boot, before any
other package module loads**.

- Hook state lives on `globalThis` under `Symbol.for("orbitutor.server.hook.<name>")`
  (`src/lib/hook.ts`): Next compiles instrumentation, proxy and every route
  module separately, so module-level variables would not reach them.
- `configureX(undefined)` restores the default. Most hooks export their
  default (`desktopX`) so an implementation can fall back to it.
- **Install before import.** Some package modules read hooks while they load:
  `server/stores.ts` (custom endpoint sync, skipped when
  `storesPerRequest()`), `server/keys.ts` (`initAuthEnv()`, a no-op when
  `processEnvKeys()` is false). Install the hooks from a module whose static
  import graph does not reach `server/stores.ts`, `server/keys.ts`,
  `server/index.ts`, `server/plugins.ts`, `server/jobs.ts` or
  `server/chat-handler.ts`, and import that module first.
- **Implementations must not close over boot-time module state.** Use
  `globalThis`-anchored state or what the hook passes in (for example
  `ModelsTools`).
- The packages do not fail closed on their own: an app that serves several
  users must install every hook below before serving a request.
- **Desktop-only features are registrations, not defaults** (restructure
  stream C, group 9): the app info, the API request policy, the Claude Code
  provider, the subscription connections and the desktop UI slots live in
  `apps/desktop` and are installed by its boot. Without them the packages
  have no app identity (`appInfo()` throws), refuse every API request, and
  offer no extension provider, no subscription and no desktop UI.

The desktop installs its registrations in two steps (`apps/desktop`):
`installDesktopBasics()` (`src/server/basics.ts`: app info, app paths, API
policy; loads no store) first, then `bootDesktop()` (`src/server/boot.ts`: Claude Code,
subscriptions; loads the stores). `instrumentation.ts` runs both, the CLI
scripts run both, the desktop test setup (`tests/helpers/desktop-basics.ts`,
`--import`) runs the first, and a test that needs a desktop-only provider
calls `bootDesktop()` after setting `LH_DATA_DIR`. `instrumentation.ts` then
loads `src/server/web-subscriptions.ts`, which installs the web/dev
subscription owner as the subscription runtime.

The web app installs its implementations in `apps/web/server/hooks.ts`
(`installHostedHooks()`), after its identity and folders
(`apps/web/server/app.ts` `installWebApp()`); `apps/web/instrumentation.ts`
runs both first, and its tests import `tests/helpers/hosted-hooks.ts` first
(after `tests/helpers/app-basics.ts`, `--import`). It always installs them;
the desktop never does.

**App paths and config.ts.** `config.ts` reads the app's folders
(`configureAppPaths`, `app-paths.ts`) while it loads, when `LH_DATA_DIR` /
`LH_AUTH_FILE` are unset; unconfigured (a process without the app's boot,
such as Next's build workers), it falls back to the working directory. So
the paths go in before
any module that imports `config.ts` (most of the package, including
`agent/models.ts`): the desktop installs them when
`apps/desktop/src/server/app-paths.ts` loads (imported first by `basics.ts`
and the CLI scripts), the web app in `installWebApp()` before it imports
`hooks.ts`.

## Server hooks

| Group | Hook (module) | Signature | Default (desktop) | Installed by |
|---|---|---|---|---|
| 1 stores | `configureStoreScope` (`server/active-stores.ts`) | `(scope?: StoreScope)`; `StoreScope { current(): Stores; perRequest(): boolean }` | `desktopStoreScope`: the fs adapters (`desktopStores`); `perRequest` false | `hostedStoreScope` (`apps/web/server/active-stores.ts`): the signed-in user's loaded stores; throws without a user |
| 1 ids | `configureOwnershipGates` (`server/ownership-gates.ts`) | `(gates?: OwnershipGates)`; `{ foreignChat(chatId, body): Response \| undefined; foreignFolder(folderId, body): Response \| undefined; activityTargetOwned(kind, id): boolean }` | `desktopOwnershipGates`: every gate passes | `hostedOwnershipGates` (`apps/web/server/foreign-ids.ts`): 404 for another user's chat, folder or activity |
| 2 keys | `configureKeySource` (`server/key-source.ts`) | `(source?: KeySource)`; `KeySource { processEnv(): boolean }` | `desktopKeySource`: env is a key source; saved keys are reflected into `process.env` | `{ processEnv: () => false }`: keys only from the user's stores |
| 2 models | `configureModelsSource` (`agent/models.ts`) | `(source?: ModelsSource)`; `{ models(tools: ModelsTools): MutableModels; openRouterApiKey(): string \| undefined; collections?(): Iterable<MutableModels> }`; `ModelsTools { syncProviders(models); withCatalogOverlay(provider) }` | `desktopModelsSource`: one process-wide collection, every builtin provider plus the registered extension providers (group 9), auth from env | `hostedModelsSourceHook` (`apps/web/server/models.ts`): one collection per user, plain-key providers only, auth from the user's keys (`configureHostedModels`, installed by `apps/web/server/secrets.ts` at boot) |
| 2 STT key | `configureSttKeyMissing` (`server/stt-key.ts`) | `(reply?: () => Response)`; read by `sttKeyMissingResponse()` (GET /api/stt/token without a Deepgram key) | `desktopSttKeyMissing`: 503 that says where the key goes (auth.json, .env.local) | `savedSttKeyMissing` (`apps/web/server/stt-key.ts`): 409 provider-key envelope pointing at Settings → Keys |
| 2 model fetch | `configureModelFetch` (`server/model-fetch.ts`) | `(policy?: ModelFetchPolicy)`; `{ fetch(): FetchFunction \| undefined; refused(error): boolean }` | `desktopModelFetch`: no forced fetch (global `fetch` for discovery) | `hostedModelFetchPolicy` (`apps/web/server/model-fetch.ts`): the public-address-only (SSRF-safe) fetch |
| 2 model catalog | `configureModelCatalogOrigin` (`server/model-catalog-origin.ts`) | `(origin?: string)`; read by `modelCatalogOrigin()` (the manual catalog refresh, `server/remote-model-catalog.ts`) | `https://pi.dev` | the e2e stand-in's origin, only in the web app's e2e test mode (`e2eModelCatalogOrigin`, `apps/web/server/model-catalog-origin.ts`); otherwise the default |
| 3 registries | `configureRegistryScope` (`agent/registry-scope.ts`) | `(scope?: RegistryScope)`; `{ state(key, create); scoped(); local?(token, create); each?(body) }`. Readers: `registryState`, `registryLocal`, `eachRegistryScope`, `registriesScoped` | none: `globalThis[key]`, one closure instance, `each` runs once | `hostedRegistryScope` (`apps/web/server/tenant.ts`): per-user state |
| 4 streams | `configureStreamScope` (`server/stream-scope.ts`) | `(scope?: StreamScope)`; `{ eventSubscriber(): EventSubscriber \| undefined; turnStream(response): Response }`; `EventSubscriber { accepts(event, meta); respond(response) }` | `desktopStreamScope`: every event and a 25 s ping; the turn stream unwrapped | `hostedStreamScope` (`apps/web/server/sse.ts`): the user's events only, 15 s pings, drain + reconnect frame |
| 5 turns | `configureTurnHooks` (`server/turn-hooks.ts`) | `(hooks?: TurnHooks)`; `{ beforeInput?(text): Promise<void>; confirmDurable(): (() => Promise<void>) \| undefined }` | `desktopTurnHooks`: no pre-turn step; the stream closes at settle | `hostedTurnHooks` (`apps/web/server/turn-durability.ts`): materialize referenced uploads; hold the last frames for the confirmed flush |
| 5 drain | `configureDrainRefusal` (`server/turn-hooks.ts`) | `(refusal?: () => Response \| null)`; read by `drainRefusal()` in the routes that start turns, side chats, imports and extractions | never refuses (`null`) | `drainRefusal` (`apps/web/server/shutdown.ts`): 503 + `Retry-After` while draining |
| 5 uploads | `configureUploadIntake` (`server/upload-intake.ts`) | `(intake?: UploadIntake)`; `{ reader(): UploadReader \| undefined }`; `UploadReader(ids, maxTotalBytes) → UploadedFile[] \| "unknown" \| "too-big"` | no reader: `POST /api/graph/import` reads multipart form data | `hostedUploadIntake` (`apps/web/server/uploads.ts`): JSON `{uploads: [{uploadId, path}]}` read from ready uploads |
| 6 file access | `configureFileAccessPolicy` (`server/file-access.ts`) | `(provider?: () => FileAccessPolicy)` | `desktopFileAccessPolicy`: the settings record's folder preferences | `fileAccessPolicyHook` (`apps/web/server/file-access.ts`): `{ scope: <the user's scratch dir> }` |
| 6 file access | `configureFileScopeRequired` (`agent/tools/file-access.ts`) | `(required?: () => boolean)`; read by `fileScopeRequired()` | false: home-relative paths | `() => true`: a policy without `scope` is refused (fail closed) |
| 7 plugins | `configurePluginScope` (`server/plugin-scope.ts`) | `(scope?: PluginScope)`; `{ scoped(): boolean; current(): PluginScopeInstance }`; `PluginScopeInstance { id; paths(): PluginPaths; syncAfterCall(): Promise<void>; syncInBackground(): void }`. Eviction: `disposeUserPlugins(id)` (`server/plugins.ts`) | `desktopPluginScope`: one process-wide runtime over the data dir; every event; no sync | `hostedPluginScope` (`apps/web/server/plugin-scope.ts`): per-user runtime in the scratch dir, the user's events only, R2 mirror after calls |
| 8 capabilities | `configureCapabilityGate` (`capabilities.ts`) | `(gate?: CapabilityGate)`; `{ isOn(id): boolean; refusal(id): Error }`. Readers: `capabilityOn(id)`, `assertCapability(id)` | `allCapabilitiesOn` | `hostedCapabilityGate` (`apps/web/server/capabilities.ts`): the web v1 table; `HostedCapabilityError` |
| 8 API policy | `configureApiRequestPolicy` (`server/api-request-policy.ts`) | `(refusal?: (request, env) => string \| undefined)`; read by `apiRequestRefusal(request, env?)` (proxy, streamed plugin document route) | refuses every request (the policy is the app's) | desktop: `desktopApiRequestRefusal` (`apps/desktop/src/server/desktop-access.ts`: window capability or browser-only checks), by `installDesktopBasics`; web: `hostedCsrfRefusal` (`apps/web/server/request-guards.ts`) |
| 8 trusted client | `configureApiTrustedClient` (`server/api-request-policy.ts`) | `(check?: (request, env) => boolean \| undefined)`; read by `apiTrustedClient` (the custom endpoint editor's same-origin rule) | `undefined`: the Origin rule applies | desktop: `desktopTrustedClient` (the window capability when the shell launched the server), by `installDesktopBasics` |
| 9 app paths | `configureAppPaths` (`app-paths.ts`) | `({ appRoot, dataDir, authFile })`; read by `appPaths()` (`config.ts` data and auth-file defaults at load, the dev browser helper's Electron app) | none: `appPaths()` throws; `config.ts` falls back to the working directory | desktop: apps/desktop, its `data/` and `auth.json` (`src/server/app-paths.ts`); web: apps/web likewise (`server/app.ts`); server package tests: a temp dir (`tests/helpers/app-info.ts`) |
| 9 app info | `configureAppInfo` (`app-info.ts`) | `({ version, homepage })`; read by `appInfo()` (model identity `appIdentity()` in `agent/models.ts`, the plugin host's `minAppVersion` check) | none: `appInfo()` throws | desktop: its `package.json` (`installDesktopBasics`); server package tests: a test identity (`tests/helpers/app-info.ts`, `--import`) |
| 9 providers | `registerProviderExtension` (`agent/provider-extensions.ts`) | `({ provider: Provider; available(): boolean })`. Readers: `providerExtensions()`, `isExtensionProvider(id)`, `extensionProviderAvailable(id)` | none; `claude-code` (core contract id) is an extension id and unavailable | desktop: the Claude Code CLI provider, available on opt-in + installation (`bootDesktop`) |
| 9 subscriptions | `configureSubscriptionConnections` (`agent/subscription-providers.ts`) | `(connections?: SubscriptionConnections)`; `{ connected(provider); backgroundAllowed(provider); scopeCurrent(provider, scope); onChange(listener); refreshModels(provider?); model(provider, id); models(); stream(provider, models, background, lifecycle?) }`. Readers: `isSubscriptionProvider`, `subscriptionConnected`, `connectionBackgroundAllowed`, `connectionScopeCurrent`, `onSubscriptionChange`, `refreshSubscriptionModels`, `subscriptionModel(s)`, `subscriptionStream`, plus the error text `chatGPTStreamError`, `nativeSubscriptionError` | none connected (which ids are subscriptions is the core contract) | desktop: `desktopSubscriptionConnections` (`apps/desktop/src/agent/subscription-connections.ts`: the ChatGPT and native bridges over Electron IPC or the web/dev runtime), by `bootDesktop` |
| 8 demo browser | `configureDemoBrowser` (`agent/subagents/headless.ts`) | `(browser?: DemoBrowser)`; `{ available(); unavailableReason(); runDemo(html, opts) }` | `desktopDemoBrowser`: the Electron browser service, else a system Chrome | `hostedDemoBrowser` (`apps/web/server/demo-checks.ts`): the sandboxed server Chromium under limits |

Capability ids are the apps' names (`claudeCode`, `communityPlugins`,
`chatgptSubscription`, `copilotSubscription`, `xaiSubscription`,
`demoBrowserChecks`, …), the same keys as the UI's `Capabilities` prop
(`packages/ui/src/components/capabilities.tsx`). An id the gate does not know
is on.

Hooks that existed before D1 and stay as they are: `configureEventScope`
(`@orbitutor/core/events`), `setFileAccessPolicy` (`agent/tools/file-access.ts`,
wired by `chat-handler.ts` to `fileAccessPolicy()` above),
`configureProviderSource` (`agent/models.ts`, the custom endpoint),
and `configureWorkerRequestAdmission`.

Not hooks: the user context, sign-in, leases, ownership, uploads, account and
the Postgres stores are web-app code (`apps/web/server`, `apps/web/server/pg`).
They reach the shared code only through the hooks above.

## UI facts and slots (`@orbitutor/ui/providers`)

The shared React layer reads no mode. The app passes **facts** (data) and
**slots** (components) at the root layout:

```tsx
<AppFactsProvider facts={facts} slots={slots}>…</AppFactsProvider>
// or AppProviders (adds the theme provider) with the same props
```

| Name | Type | Default | Used by |
|---|---|---|---|
| `facts.sidebarDrawer` | `boolean` | off | `SidebarProvider`: below `DRAWER_BELOW` (768 px) the sidebar is an overlay drawer |
| `facts.barePaths` | `readonly string[]` | none | `AppShell`: these pathnames render without sidebar, plugin widgets and shortcuts |
| `facts.newSessionIsHome` | `boolean` | off | the app has no home screen: `/chat/new` (`DraftShell`) shows the due list and the study days, and the sidebar's "Due practice" row opens it |
| `facts.signInPath` | `string` | none | `ChatErrorBanner`: when the server says that the learner is signed out, the banner has a link to this page (new tab) |
| `slots.AccountMenu` | `ComponentType` | none | the sidebar footer, below Settings |
| `slots.SubscriptionProviders` | `ComponentType<{ children }>` | none | `SettingsDialogProvider` wraps its tree in it when a subscription sign-in can run (`subscriptionsAvailable`) |
| `slots.ChatGPTConnection` | `ComponentType<{ setup?; labelClassName? }>` | none | the Subscriptions group (Providers, setup) when `chatgptSubscription` is on |
| `slots.NativeSubscriptionConnection` | `ComponentType<{ providerId; labelClassName? }>` | none | the Subscriptions group, per native subscription that is on |
| `slots.SubscriptionBackgroundAccess` | `ComponentType<{ provider }>` | none | under each background model slot (Settings → Agent, setup) |
| `slots.ClaudeCodeStatus` | `ComponentType` | none | Providers → External CLI when `claudeCode` is on |
| `slots.PhonePairing` | `ComponentType` | none | the onboarding wizard's phone page (slice L7); without it the wizard has no phone page |
| `slots.UpdateSettings` | `ComponentType<{ autoUpdate; onAutoUpdateChange(on) }>` | none | Settings → General |

The desktop fills the last seven in `apps/desktop/components/desktop-slots.tsx`
(`DesktopSlots`, rendered by its root layout). Settings → General shows only
when `UpdateSettings` is filled.

Slots are client components, so the app passes them from a client component
(the web app: `apps/web/components/hosted-app-facts.tsx`, rendered by its
root layout inside `HostedProvider`, with `AccountMenu`). Both apps use the
same first-run flow: the onboarding wizard that `AppShell` mounts
(`packages/ui/src/components/onboarding/`). The capability map stays a prop of `CapabilitiesProvider`.
