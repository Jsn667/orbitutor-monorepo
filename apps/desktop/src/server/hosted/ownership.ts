/**
 * The user→machine ownership hooks of hosted mode. PLACEHOLDER: WS3 replaces
 * this file with the lease and fly-replay logic
 * (docs/web-app/spikes/ws03-fly-replay.md). Keep the exported signatures.
 *
 * - `ensureOwnership(userId)`: called by withUser after the session check and
 *   before the user's data is loaded. Resolves `{ok: true, epoch}` when this
 *   machine holds (or just claimed) the user's lease, or `{ok: false,
 *   response}` with the response to send instead (a fly-replay or a 503).
 * - `proxyOwnershipHook(request)`: called by proxy.ts for a request that
 *   carries a session cookie. Returns a response (fly-replay) to short-circuit,
 *   or undefined to continue.
 */
export type OwnershipResult = { ok: true; epoch: number } | { ok: false; response: Response };

/** No-op until WS3: every machine owns every user, epoch 0. */
export async function ensureOwnership(userId: string): Promise<OwnershipResult> {
	void userId;
	return { ok: true, epoch: 0 };
}

/** No-op until WS3. */
export async function proxyOwnershipHook(request: Request): Promise<Response | undefined> {
	void request;
	return undefined;
}
