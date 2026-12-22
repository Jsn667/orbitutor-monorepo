/** Dictation with the learner's own Deepgram key (issue 12 E). */
import { deepgramToken } from "@/lib/dictation-deepgram";
import { deepgramGrant } from "@/solo/deepgram-token";

/** The grant as the phone's `GET /api/stt/token` answers it. */
const token = (key: string | undefined, answer: () => Promise<Response>) =>
	deepgramToken((async () => {
		const { status, body } = await deepgramGrant(key, answer as typeof fetch);
		return new Response(JSON.stringify(body), { status });
	}) as typeof fetch);
const reply = (status: number, body: object) => async () =>
	new Response(JSON.stringify(body), { status });

it("gets a token, or says what is wrong", async () => {
	jest.spyOn(console, "warn").mockImplementation(() => {});
	await expect(token("k", reply(200, { access_token: "t" }))).resolves.toBe("t");
	await expect(token(undefined, reply(200, {}))).rejects.toThrow("deepgram-no-phone-key");
	await expect(token("k", reply(403, {}))).rejects.toThrow("deepgram-grant");
	await expect(token("k", () => Promise.reject(new TypeError("offline")))).rejects.toThrow(
		"deepgram-grant",
	);
});
