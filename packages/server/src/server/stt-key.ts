/**
 * The dictation token route's reply when no Deepgram key is available
 * (HOOKS.md, group 2). GET /api/stt/token answers with it instead of minting
 * a token.
 *
 * Default (the desktop): a 503 that says where the key goes (auth.json, or
 * .env.local in dev). An app whose keys belong to signed-in users installs
 * its own reply (apps/web: the provider-key envelope that points at
 * Settings → Keys).
 */
import { hook } from "../lib/hook.ts";

export type SttKeyMissingReply = () => Response;

export const desktopSttKeyMissing: SttKeyMissingReply = () =>
	Response.json({ message: "No DEEPGRAM_API_KEY — add it to auth.json (desktop) or .env.local (dev)." }, { status: 503 });

const reply = hook<SttKeyMissingReply>("stt-key-missing", desktopSttKeyMissing);

/** Install (or with `undefined` remove) the app's reply. */
export function configureSttKeyMissing(missing: SttKeyMissingReply | undefined): void {
	reply.set(missing);
}

/** The reply for a dictation request with no Deepgram key. */
export function sttKeyMissingResponse(): Response {
	return reply.get()();
}
