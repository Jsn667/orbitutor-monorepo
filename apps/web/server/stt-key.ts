/**
 * The dictation token route's reply when the signed-in user has saved no
 * Deepgram key (`configureSttKeyMissing`, installed by hooks.ts): a 409 in
 * the app's provider-key envelope (code provider_key_missing; the wording
 * matches the UI's isProviderKeyRefusal), never the desktop's file-path
 * advice.
 */
import { PROVIDER_KEY_MISSING_CODE } from "@orbitutor/core";
import type { SttKeyMissingReply } from "@orbitutor/server/server/stt-key.ts";

const SAVED_KEY_MISSING = "No Deepgram key is set — add one in Settings → Keys";

export const savedSttKeyMissing: SttKeyMissingReply = () =>
	Response.json({ error: SAVED_KEY_MISSING, message: SAVED_KEY_MISSING, code: PROVIDER_KEY_MISSING_CODE }, { status: 409 });
