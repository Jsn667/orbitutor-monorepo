/**
 * The desktop's `GET /api/stt/token` with the learner's Deepgram key on this
 * phone (issue 12 E): a token for one dictation, 300 s.
 */
export async function deepgramGrant(
	key: string | undefined,
	doFetch: typeof fetch,
): Promise<{ status: number; body: object }> {
	if (!key) return { status: 503, body: { noPhoneKey: true } };
	try {
		const res = await doFetch("https://api.deepgram.com/v1/auth/grant", {
			method: "POST",
			headers: { Authorization: `Token ${key}`, "Content-Type": "application/json" },
			body: JSON.stringify({ ttl_seconds: 300 }),
		});
		const data = res.ok ? ((await res.json()) as { access_token?: unknown }) : null;
		if (typeof data?.access_token === "string")
			return { status: 200, body: { token: data.access_token } };
		console.warn("dictation: no Deepgram token", res.status);
	} catch (error) {
		console.warn("dictation: Deepgram is not reachable", error);
	}
	return { status: 502, body: {} };
}
