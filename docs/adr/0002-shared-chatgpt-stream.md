# 0002. The ChatGPT stream is shared, and each app gives it a bridge

- Status: accepted (2026-12-21, owner)

## Context

The phone's solo version (old phone repo, slices A to E4) runs the desktop's lesson engine on the iPhone. A script (`apps/mobile/scripts/solo-engine/build.cjs`) bundles the engine with esbuild. In the old repos, it read the desktop fork's source through a sibling folder.

In the monorepo, the engine's modules are in `packages/server` and `packages/core`, except one: the ChatGPT stream (`apps/desktop/src/agent/chatgpt-stream.ts`). The stream calls the desktop's ChatGPT bridge, which asks the Electron process for the account. The old build replaced the bridge file with the phone's version at bundle time.

The monorepo rule says that `apps/mobile` must not depend on `apps/desktop` (`AGENTS.md`, "Dependency direction").

## Decision

1. Move the stream logic to `packages/server/src/agent/chatgpt-stream.ts`. Its `chatGPTStream` takes a `ChatGPTBridge` as its first parameter: `scope`, `scopeCurrent`, `lease`, `denial` and `abortController`.
2. The desktop keeps `apps/desktop/src/agent/chatgpt-stream.ts` as a thin file. It passes the desktop bridge (`chatgpt-bridge.ts`, the Electron account) and keeps its old exports, so its callers and tests do not change.
3. The phone passes its own bridge (`apps/mobile/src/solo/engine/chatgpt-bridge.ts`, the account on the phone). The engine build reads only `packages/server`, `packages/core` and the phone's own files. It does not replace files by name to change the bridge.

## Consequences

- The phone and the desktop run the same ChatGPT stream code. A fix to the stream reaches both.
- The bridge is a small interface with two versions. A change to it must update both and pass the desktop and the phone tests.
- `packages/server` gets one more module that the phone bundles. The engine build still fails when a bundled module needs a Node module that the phone does not have.
- The engine build still replaces some desktop-only modules (for example the file tools) with phone versions. Those are outside this decision.
