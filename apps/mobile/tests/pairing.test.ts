/**
 * src/lib/pairing.ts: payload parse (pin, https origins with new URL()),
 * pairing (first answer decides), reachability (401 = unpaired, only from a
 * server that passes the pin) and the remote fetch adapter.
 *
 * The fake network acts like the native PinnedFetch: each server has a
 * certificate pin, and a request whose pin does not match is refused
 * BEFORE the server receives it. `received` shows what each server got.
 *
 * Protocol 2 (an older Mac): the POST answers 200 with the token.
 * Protocol 3 (desktop 0.9.0): the POST answers 202, then the phone polls
 * GET /phone/v1/pair/<id> until the Mac answers (see `pollingMac` below).
 */
import {
	PAIR_WAIT_MARGIN_MS,
	PairingCancelledError,
	PairingError,
	PinMismatchError,
	findReachableUrl,
	gatewayOrigin,
	isValidPin,
	pair,
	pairingRefusal,
	parsePairingPayload,
	remoteFetch,
	type Connection,
	type PinnedFetch,
} from "@/lib/pairing";

const CODE = "c".repeat(24);
const PIN = `sha256/${"A".repeat(42)}Q=`;
const OTHER_PIN = `sha256/${"B".repeat(42)}Q=`;
const TAILSCALE = "https://100.64.0.5:47821";
const LAN = "https://192.168.1.20:47821";
const payloadText = (over: Record<string, unknown> = {}) =>
	JSON.stringify({
		lh: 2,
		name: "Studio Mac",
		urls: [TAILSCALE, LAN],
		pin: PIN,
		code: CODE,
		...over,
	});

type Answer = Response | "unreachable" | "hang";
type Received = { url: string; authorization: string | null; body: unknown };

/** Servers by origin, each with its certificate pin. */
function fakeNetwork(servers: Record<string, { pin?: string; answer: Answer }>) {
	const received: Record<string, Received[]> = {};
	const attempts: { url: string; pin: string }[] = [];
	const fetchImpl: PinnedFetch = (url, init) => {
		attempts.push({ url, pin: init.pin });
		const origin = new URL(url).origin;
		const server = servers[origin];
		if (!server || server.answer === "unreachable")
			return Promise.reject(new TypeError("Network request failed"));
		// The verifier: the TLS handshake ends here when the pin is wrong.
		if ((server.pin ?? PIN) !== init.pin) return Promise.reject(new PinMismatchError());
		if (server.answer === "hang")
			return new Promise<Response>((_, reject) =>
				init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
			);
		(received[origin] ??= []).push({
			url,
			authorization: new Headers(init.headers).get("authorization"),
			body: init.body,
		});
		return Promise.resolve(server.answer.clone());
	};
	return { fetchImpl, received, attempts };
}
const json = (status: number, body: unknown) =>
	new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json" } });
const PAIRED = {
	token: "t".repeat(43),
	deviceId: "dev_abc",
	protocol: 2,
	server: { name: "Studio Mac (server)", version: "0.6.1" },
};

describe("gatewayOrigin (new URL())", () => {
	it.each([
		[TAILSCALE, TAILSCALE],
		[`${LAN}/`, LAN],
		["https://[fd7a:115c:a1e0::1]:47821", "https://[fd7a:115c:a1e0::1]:47821"],
	])("accepts %s", (text, origin) => {
		expect(gatewayOrigin(text)).toBe(origin);
	});

	it.each([
		["plain http", "http://100.64.0.5:47821"],
		["another scheme", "ftp://100.64.0.5:47821"],
		["user info", "https://user:pw@100.64.0.5:47821"],
		["a path", "https://100.64.0.5:47821/phone"],
		["a query", "https://100.64.0.5:47821?x=1"],
		["a fragment", "https://100.64.0.5:47821#x"],
		["a space", "https://a b:47821"],
		["a default port written out", "https://100.64.0.5:443"],
		["no host", "https://"],
		["not text", 5],
		["a host that new URL() rewrites", "https://0x7f.1:47821"],
	])("refuses %s", (_name, text) => {
		expect(gatewayOrigin(text)).toBeNull();
	});
});

describe("parsePairingPayload", () => {
	it("reads the name, the https addresses, the pin and the code; ignores space around the text", () => {
		expect(parsePairingPayload(`  ${payloadText()}\n`)).toEqual({
			protocol: 2,
			name: "Studio Mac",
			urls: [TAILSCALE, LAN],
			pin: PIN,
			code: CODE,
		});
	});

	it("reads text with curly double quotes (iOS smart punctuation changes typed quotes)", () => {
		const curly = payloadText()
			.replace(/"(?=[^"]*"[:,}\]])/g, "“")
			.replace(/"/g, "”");
		expect(curly).not.toContain('"');
		expect(parsePairingPayload(curly)).toEqual(parsePairingPayload(payloadText()));
	});

	it("refuses text that is not a pairing code", () => {
		expect(() => parsePairingPayload("hello")).toThrow(PairingError);
		expect(() => parsePairingPayload("{}")).toThrow("not an OrbiTutor pairing code");
		expect(() => parsePairingPayload("null")).toThrow("not an OrbiTutor pairing code");
	});

	it("accepts protocol 2 (an older Mac) and protocol 3 (Allow on the Mac)", () => {
		expect(parsePairingPayload(payloadText({ lh: 2 })).protocol).toBe(2);
		expect(parsePairingPayload(payloadText({ lh: 3 })).protocol).toBe(3);
	});

	it("refuses another protocol, including the plain HTTP protocol 1", () => {
		for (const lh of [1, 4, "3", null])
			expect(() => parsePairingPayload(payloadText({ lh }))).toThrow(
				"This pairing code is from a different OrbiTutor version. Update the app on the computer and on the phone.",
			);
	});

	it("refuses a payload without a valid pin", () => {
		for (const pin of [
			undefined,
			"",
			"sha256/short",
			`sha1/${"A".repeat(42)}Q=`,
			`sha256/${"A".repeat(43)}`,
			7,
		]) {
			expect(() => parsePairingPayload(payloadText({ pin }))).toThrow("no valid certificate pin");
		}
	});

	it("refuses a short or missing code", () => {
		expect(() => parsePairingPayload(payloadText({ code: "abc" }))).toThrow("incomplete");
		expect(() => parsePairingPayload(payloadText({ code: undefined }))).toThrow("incomplete");
	});

	it("keeps only https gateway origins, without duplicates, and refuses a payload with none", () => {
		const parsed = parsePairingPayload(
			payloadText({
				urls: [
					"http://10.0.0.2:47821",
					"https://10.0.0.2:47821",
					"https://10.0.0.2:47821/",
					"ftp://x",
					"https://h/path",
					5,
				],
			}),
		);
		expect(parsed.urls).toEqual(["https://10.0.0.2:47821"]);
		expect(() => parsePairingPayload(payloadText({ urls: [] }))).toThrow("no network address");
		expect(() => parsePairingPayload(payloadText({ urls: ["http://100.64.0.5:47821"] }))).toThrow(
			"no network address",
		);
	});

	it("uses a default name", () => {
		expect(parsePairingPayload(payloadText({ name: "" })).name).toBe("your computer");
	});
});

describe("pair with a protocol 2 Mac (the POST answers with the token)", () => {
	const payload = parsePairingPayload(payloadText());

	it("posts the code and the device name with the pin, and returns the connection with the pin", async () => {
		const net = fakeNetwork({ [TAILSCALE]: { answer: json(200, PAIRED) } });
		const connection = await pair(payload, "Test iPhone", net.fetchImpl);
		expect(net.attempts).toEqual([{ url: `${TAILSCALE}/phone/v1/pair`, pin: PIN }]);
		expect(JSON.parse(String(net.received[TAILSCALE]![0]!.body))).toEqual({
			code: CODE,
			deviceName: "Test iPhone",
		});
		expect(connection).toMatchObject({
			name: "Studio Mac (server)",
			urls: payload.urls,
			pin: PIN,
			token: PAIRED.token,
			deviceId: "dev_abc",
		});
	});

	it("moves on from an unreachable address and puts the working address first", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: "unreachable" },
			[LAN]: { answer: json(200, PAIRED) },
		});
		const connection = await pair(payload, "iPhone", net.fetchImpl);
		expect(net.attempts.map((a) => a.url)).toEqual([
			`${TAILSCALE}/phone/v1/pair`,
			`${LAN}/phone/v1/pair`,
		]);
		expect(connection.urls).toEqual([LAN, TAILSCALE]);
	});

	it("moves on from an address that does not answer in time", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: "hang" },
			[LAN]: { answer: json(200, PAIRED) },
		});
		expect((await pair(payload, "iPhone", net.fetchImpl, { timeoutMs: 20 })).urls[0]).toBe(LAN);
	});

	it("sends the code only to the server that passes the pin", async () => {
		// Another device at the Tailscale address (another network): it gets nothing.
		const net = fakeNetwork({
			[TAILSCALE]: { pin: OTHER_PIN, answer: json(200, { ...PAIRED, token: "stolen".repeat(8) }) },
			[LAN]: { answer: json(200, PAIRED) },
		});
		const connection = await pair(payload, "iPhone", net.fetchImpl);
		expect(net.received[TAILSCALE]).toBeUndefined();
		expect(connection.token).toBe(PAIRED.token);
		expect(connection.urls[0]).toBe(LAN);
	});

	it("says so when only devices with another certificate answer", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { pin: OTHER_PIN, answer: json(200, PAIRED) },
			[LAN]: { answer: "unreachable" },
		});
		await expect(pair(payload, "iPhone", net.fetchImpl)).rejects.toThrow(
			"but it is not Studio Mac. Nothing was sent.",
		);
		expect(net.received).toEqual({});
	});

	it("refuses a payload without a valid pin before it sends anything", async () => {
		const net = fakeNetwork({ [TAILSCALE]: { answer: json(200, PAIRED) } });
		await expect(pair({ ...payload, pin: "" }, "iPhone", net.fetchImpl)).rejects.toThrow(
			"no valid certificate pin",
		);
		expect(net.attempts).toEqual([]);
	});

	it("never sends the code to an http address, even when the payload object has one", async () => {
		const net = fakeNetwork({ "http://100.64.0.5:47821": { answer: json(200, PAIRED) } });
		await expect(
			pair({ ...payload, urls: ["http://100.64.0.5:47821"] }, "iPhone", net.fetchImpl),
		).rejects.toThrow("cannot reach");
		expect(net.attempts).toEqual([]);
	});

	it("stops at the first refusal: the code is one-use", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: {
				answer: json(401, {
					error:
						"The pairing code is not valid or has expired. Show a new QR code on the computer.",
				}),
			},
			[LAN]: { answer: json(200, PAIRED) },
		});
		await expect(pair(payload, "iPhone", net.fetchImpl)).rejects.toThrow(
			"The pairing code is not valid or has expired",
		);
		expect(net.attempts).toHaveLength(1);
	});

	it("shows text written for the user for any other refusal, never the Mac's raw text", async () => {
		const net = fakeNetwork({ [TAILSCALE]: { answer: new Response("busy", { status: 503 }) } });
		await expect(pair(payload, "iPhone", net.fetchImpl)).rejects.toThrow(
			"The computer refused the pairing. Show a new QR code on the computer, and then try again.",
		);
		const raw = fakeNetwork({
			[TAILSCALE]: { answer: json(400, { error: "invalid JSON" }) },
		});
		await expect(pair(payload, "iPhone", raw.fetchImpl)).rejects.not.toThrow("invalid JSON");
	});

	it("tells the user to wait when the Mac's server is not ready (502)", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: json(502, { error: "The LearnHarness server is not reachable." }) },
		});
		await expect(pair(payload, "iPhone", net.fetchImpl)).rejects.toThrow(
			"OrbiTutor on the computer is not ready.",
		);
	});

	it("refuses an invalid answer and another protocol", async () => {
		await expect(
			pair(
				payload,
				"iPhone",
				fakeNetwork({ [TAILSCALE]: { answer: json(200, { deviceId: "x" }) } }).fetchImpl,
			),
		).rejects.toThrow("invalid pairing answer");
		await expect(
			pair(
				payload,
				"iPhone",
				fakeNetwork({ [TAILSCALE]: { answer: json(200, { ...PAIRED, protocol: 1 }) } }).fetchImpl,
			),
		).rejects.toThrow("different phone protocol");
	});

	it("names the Mac when no address answers", async () => {
		await expect(pair(payload, "iPhone", fakeNetwork({}).fetchImpl)).rejects.toThrow(
			"The phone cannot reach Studio Mac.",
		);
	});
});

describe("pairingRefusal (texts written for the user, never the Mac's text)", () => {
	it.each([
		[401, "The pairing code is not valid or has expired. Show a new QR code on the computer."],
		[
			403,
			"The computer did not allow this phone. Show a new QR code on the computer to try again.",
		],
		[
			404,
			"This pairing ended on the computer. Show a new QR code on the computer, and then try again.",
		],
		[
			408,
			"No one allowed this phone on the computer in time. Show a new QR code on the computer, and then try again.",
		],
		[429, "Too many wrong pairing codes came from this phone. Show a new QR code on the computer."],
		[
			500,
			"The computer could not ask you to allow this phone. Show a new QR code on the computer, and then try again.",
		],
		[502, "OrbiTutor on the computer is not ready. Wait a moment, and then try again."],
		[
			418,
			"The computer refused the pairing. Show a new QR code on the computer, and then try again.",
		],
	])("%i", (status, text) => {
		expect(pairingRefusal(status)).toBe(text);
	});
});

describe("pair with a protocol 3 Mac (Allow on the Mac, then polls)", () => {
	const payload = parsePairingPayload(payloadText({ lh: 3 }));
	const PAIRING_ID = "p".repeat(43);
	const PENDING = {
		status: "pending",
		pairingId: PAIRING_ID,
		pollAfterMs: 2000,
		expiresInMs: 60_000,
		protocol: 3,
	};
	const PAIRED3 = { status: "paired", ...PAIRED, protocol: 3 };
	type Step = Response | "unreachable" | "hang";

	/**
	 * A Mac at `origin` (the pin is PIN): the POST answers `start`, and each
	 * poll takes the next step from `polls` (the last step repeats). A fake
	 * clock moves with each wait, so the tests need no real time.
	 */
	function pollingMac({
		start = json(202, PENDING),
		polls = [json(200, PAIRED3)],
		origin = TAILSCALE,
		others = {},
	}: {
		start?: Response;
		polls?: Step[];
		origin?: string;
		others?: Record<string, "unreachable">;
	} = {}) {
		let clock = 0;
		const waits: number[] = [];
		const requests: { url: string; method: string; pin: string; authorization: string | null }[] =
			[];
		let next = 0;
		const fetchImpl: PinnedFetch = (url, init) => {
			const at = new URL(url).origin;
			if (at !== origin || others[at])
				return Promise.reject(new TypeError("Network request failed"));
			if (init.pin !== PIN) return Promise.reject(new PinMismatchError());
			requests.push({
				url,
				method: init.method ?? "GET",
				pin: init.pin,
				authorization: new Headers(init.headers).get("authorization"),
			});
			const step: Step = url.endsWith("/phone/v1/pair")
				? start
				: polls[Math.min(next++, polls.length - 1)]!;
			if (step === "unreachable") return Promise.reject(new TypeError("Network request failed"));
			if (step === "hang")
				return new Promise<Response>((_, reject) =>
					init.signal?.addEventListener("abort", () => reject(new Error("aborted"))),
				);
			return Promise.resolve(step.clone());
		};
		const sleep = async (ms: number) => {
			waits.push(ms);
			clock += ms;
		};
		const polled = () => requests.filter((r) => r.method === "GET");
		return { fetchImpl, sleep, now: () => clock, waits, requests, polled };
	}

	it("posts the code, polls the same address with the pin and no token, and returns the connection", async () => {
		const mac = pollingMac({
			origin: LAN,
			polls: [json(202, { status: "pending", pollAfterMs: 2000 }), json(200, PAIRED3)],
		});
		const onWaitingForAllow = jest.fn();
		const connection = await pair(payload, "Test iPhone", mac.fetchImpl, {
			sleep: mac.sleep,
			now: mac.now,
			onWaitingForAllow,
		});
		expect(onWaitingForAllow).toHaveBeenCalledTimes(1);
		expect(mac.requests).toEqual([
			{ url: `${LAN}/phone/v1/pair`, method: "POST", pin: PIN, authorization: null },
			{ url: `${LAN}/phone/v1/pair/${PAIRING_ID}`, method: "GET", pin: PIN, authorization: null },
			{ url: `${LAN}/phone/v1/pair/${PAIRING_ID}`, method: "GET", pin: PIN, authorization: null },
		]);
		expect(mac.waits).toEqual([2000, 2000]);
		expect(connection).toMatchObject({
			name: "Studio Mac (server)",
			urls: [LAN, TAILSCALE],
			pin: PIN,
			token: PAIRED.token,
			deviceId: "dev_abc",
		});
	});

	it.each([
		[403, "The computer did not allow this phone."],
		[404, "This pairing ended on the computer."],
		[408, "No one allowed this phone on the computer in time."],
		[500, "The computer could not ask you to allow this phone."],
		[503, "The computer refused the pairing."],
	])("a poll answer %i stops the wait with a clear text", async (status, text) => {
		const mac = pollingMac({
			polls: [json(202, { status: "pending" }), json(status, { error: "raw computer text" })],
		});
		const err = await pair(payload, "iPhone", mac.fetchImpl, {
			sleep: mac.sleep,
			now: mac.now,
		}).catch((e: unknown) => e);
		expect(err).toBeInstanceOf(PairingError);
		expect((err as Error).message).toContain(text);
		expect((err as Error).message).not.toContain("raw computer text");
		expect(mac.polled()).toHaveLength(2);
	});

	it.each([
		[401, "The pairing code is not valid or has expired."],
		[429, "Too many wrong pairing codes came from this phone."],
	])("a POST answer %i is final and starts no poll", async (status, text) => {
		const mac = pollingMac({ start: json(status, { error: "raw computer text" }) });
		await expect(
			pair(payload, "iPhone", mac.fetchImpl, { sleep: mac.sleep, now: mac.now }),
		).rejects.toThrow(text);
		expect(mac.polled()).toEqual([]);
	});

	it("a network error or a timeout on a poll is not final: the phone polls again", async () => {
		const mac = pollingMac({
			polls: ["unreachable", "hang", json(202, { status: "pending" }), json(200, PAIRED3)],
		});
		const connection = await pair(payload, "iPhone", mac.fetchImpl, {
			sleep: mac.sleep,
			now: mac.now,
			timeoutMs: 20,
		});
		expect(connection.token).toBe(PAIRED.token);
		expect(mac.polled()).toHaveLength(4);
	});

	it("stops at expiresInMs plus the margin when the Mac never gives a final answer", async () => {
		for (const polls of [[json(202, { status: "pending" })], ["unreachable" as const]]) {
			const mac = pollingMac({ polls });
			await expect(
				pair(payload, "iPhone", mac.fetchImpl, { sleep: mac.sleep, now: mac.now }),
			).rejects.toThrow(
				"The computer stopped answering. Show a new QR code on the computer, and then try again.",
			);
			expect(mac.now()).toBe(60_000 + PAIR_WAIT_MARGIN_MS);
			// One poll for each 2 s, and none after the limit.
			expect(mac.polled()).toHaveLength((60_000 + PAIR_WAIT_MARGIN_MS) / 2000 - 1);
		}
	});

	it("keeps the Mac's poll interval and time limit inside safe bounds", async () => {
		const fast = pollingMac({
			start: json(202, { ...PENDING, pollAfterMs: 0, expiresInMs: 10 * 24 * 3600 * 1000 }),
			polls: [json(202, { status: "pending", pollAfterMs: -5 })],
		});
		await expect(
			pair(payload, "iPhone", fast.fetchImpl, { sleep: fast.sleep, now: fast.now }),
		).rejects.toThrow("The computer stopped answering.");
		expect(Math.min(...fast.waits)).toBeGreaterThanOrEqual(500);
		expect(fast.now()).toBe(5 * 60_000 + PAIR_WAIT_MARGIN_MS);

		const slow = pollingMac({
			polls: [json(202, { status: "pending", pollAfterMs: 5000 }), json(200, PAIRED3)],
		});
		await pair(payload, "iPhone", slow.fetchImpl, { sleep: slow.sleep, now: slow.now });
		expect(slow.waits).toEqual([2000, 5000]);
	});

	it("Cancel stops the polls and rejects with PairingCancelledError, not a text to show", async () => {
		const controller = new AbortController();
		const mac = pollingMac({ polls: [json(202, { status: "pending" })] });
		const sleep = async (ms: number) => {
			await mac.sleep(ms);
			if (mac.polled().length === 2) controller.abort();
		};
		await expect(
			pair(payload, "iPhone", mac.fetchImpl, { sleep, now: mac.now, signal: controller.signal }),
		).rejects.toBeInstanceOf(PairingCancelledError);
		expect(mac.polled()).toHaveLength(2);
	});

	it("Cancel during a poll that hangs ends the wait at once", async () => {
		const controller = new AbortController();
		const mac = pollingMac({ polls: ["hang"] });
		const done = pair(payload, "iPhone", mac.fetchImpl, {
			sleep: mac.sleep,
			now: mac.now,
			signal: controller.signal,
			timeoutMs: 60_000,
		});
		await new Promise((r) => setTimeout(r, 0));
		expect(mac.polled()).toHaveLength(1);
		controller.abort();
		await expect(done).rejects.toBeInstanceOf(PairingCancelledError);
	});

	it("refuses a 202 without a valid pairingId and sends no poll", async () => {
		for (const pairingId of [undefined, "short", `../${"a".repeat(40)}`, 7]) {
			const mac = pollingMac({ start: json(202, { ...PENDING, pairingId }) });
			await expect(
				pair(payload, "iPhone", mac.fetchImpl, { sleep: mac.sleep, now: mac.now }),
			).rejects.toThrow("The computer sent an invalid pairing answer.");
			expect(mac.polled()).toEqual([]);
		}
		const notJson = pollingMac({ start: new Response("<html>", { status: 202 }) });
		await expect(
			pair(payload, "iPhone", notJson.fetchImpl, { sleep: notJson.sleep, now: notJson.now }),
		).rejects.toThrow("The computer sent an invalid pairing answer.");
	});

	it("refuses a final answer without a token or with another protocol", async () => {
		const noToken = pollingMac({ polls: [json(200, { status: "paired", deviceId: "x" })] });
		await expect(
			pair(payload, "iPhone", noToken.fetchImpl, { sleep: noToken.sleep, now: noToken.now }),
		).rejects.toThrow("The computer sent an invalid pairing answer.");
		const other = pollingMac({ polls: [json(200, { ...PAIRED3, protocol: 2 })] });
		await expect(
			pair(payload, "iPhone", other.fetchImpl, { sleep: other.sleep, now: other.now }),
		).rejects.toThrow("The computer runs a different phone protocol version.");
	});

	it("waits in real time between polls by default", async () => {
		jest.useFakeTimers();
		try {
			const mac = pollingMac({ polls: [json(200, PAIRED3)] });
			const done = pair(payload, "iPhone", mac.fetchImpl);
			await jest.advanceTimersByTimeAsync(1999);
			expect(mac.polled()).toEqual([]);
			await jest.advanceTimersByTimeAsync(1);
			expect((await done).token).toBe(PAIRED.token);
		} finally {
			jest.useRealTimers();
		}
	});
});

describe("findReachableUrl", () => {
	const connection: Connection = {
		name: "Mac",
		urls: [TAILSCALE, LAN],
		pin: PIN,
		token: "tok_" + "x".repeat(30),
		deviceId: "dev_1",
		pairedAt: "2026-11-14T00:00:00Z",
	};

	it("pings with the token and the pin, and returns the first answering address", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: "unreachable" },
			[LAN]: { answer: json(200, { ok: true }) },
		});
		expect(await findReachableUrl(connection, net.fetchImpl)).toEqual({ kind: "ok", url: LAN });
		expect(net.attempts[1]).toEqual({ url: `${LAN}/phone/v1/ping`, pin: PIN });
		expect(net.received[LAN]![0]!.authorization).toBe(`Bearer ${connection.token}`);
	});

	it("reports unpaired on a 401 from the Mac", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: json(401, { error: "This phone is not paired" }) },
		});
		expect(await findReachableUrl(connection, net.fetchImpl)).toEqual({ kind: "unpaired" });
	});

	it("never sends the token to a server with another certificate, and its 401 does not unpair", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { pin: OTHER_PIN, answer: json(401, {}) },
			[LAN]: { pin: OTHER_PIN, answer: json(401, {}) },
		});
		expect(await findReachableUrl(connection, net.fetchImpl)).toEqual({
			kind: "unreachable",
			wrongCertificate: true,
		});
		expect(net.received).toEqual({});
	});

	it("passes a wrong-certificate address and uses the Mac at the next one", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { pin: OTHER_PIN, answer: json(200, {}) },
			[LAN]: { answer: json(200, { ok: true }) },
		});
		expect(await findReachableUrl(connection, net.fetchImpl)).toEqual({ kind: "ok", url: LAN });
		expect(net.received[TAILSCALE]).toBeUndefined();
	});

	it("reports unreachable when no address answers or all fail with other errors", async () => {
		expect(await findReachableUrl(connection, fakeNetwork({}).fetchImpl)).toEqual({
			kind: "unreachable",
			wrongCertificate: false,
		});
		const net = fakeNetwork({ [TAILSCALE]: { answer: json(502, {}) }, [LAN]: { answer: "hang" } });
		expect(await findReachableUrl(connection, net.fetchImpl, 20)).toEqual({
			kind: "unreachable",
			wrongCertificate: false,
		});
	});

	it("sends nothing for a stored connection without a valid pin or with http addresses", async () => {
		const net = fakeNetwork({
			[TAILSCALE]: { answer: json(200, {}) },
			"http://10.0.0.2:47821": { answer: json(200, {}) },
		});
		expect((await findReachableUrl({ ...connection, pin: "" }, net.fetchImpl)).kind).toBe(
			"unreachable",
		);
		expect(
			(await findReachableUrl({ ...connection, urls: ["http://10.0.0.2:47821"] }, net.fetchImpl))
				.kind,
		).toBe("unreachable");
		expect(net.attempts).toEqual([]);
	});
});

describe("remoteFetch", () => {
	const auth = { token: "secret-token", pin: PIN };

	it("adds the base URL, the token and the pin, and keeps the caller's method, body and headers", async () => {
		const net = fakeNetwork({ [LAN]: { answer: json(200, {}) } });
		const f = remoteFetch(LAN, auth, net.fetchImpl);
		await f("/api/chat", {
			method: "POST",
			headers: { "content-type": "application/json" },
			body: "{}",
		});
		expect(net.attempts).toEqual([{ url: `${LAN}/api/chat`, pin: PIN }]);
		expect(net.received[LAN]![0]).toEqual({
			url: `${LAN}/api/chat`,
			authorization: "Bearer secret-token",
			body: "{}",
		});
	});

	it("accepts a URL object path with a query", async () => {
		const net = fakeNetwork({ [LAN]: { answer: json(200, {}) } });
		await remoteFetch(LAN, auth, net.fetchImpl)(new URL("http://ignored/api/chats?x=1"));
		expect(net.attempts[0]!.url).toBe(`${LAN}/api/chats?x=1`);
	});

	it("refuses an absolute or protocol-relative URL, so the token never goes to another host", () => {
		const net = fakeNetwork({});
		const f = remoteFetch(LAN, auth, net.fetchImpl);
		expect(() => f("https://evil.example/api")).toThrow("expected a relative path");
		expect(() => f("//evil.example/api")).toThrow("expected a relative path");
		expect(net.attempts).toHaveLength(0);
	});

	it("refuses an http base URL and a missing pin", () => {
		const net = fakeNetwork({});
		expect(() => remoteFetch("http://10.0.0.2:47821", auth, net.fetchImpl)).toThrow(
			"not an https gateway address",
		);
		expect(() => remoteFetch(LAN, { token: "t", pin: "" }, net.fetchImpl)).toThrow("no valid pin");
	});

	it("isValidPin matches the gateway format", () => {
		expect(isValidPin(PIN)).toBe(true);
		expect(isValidPin(PIN.replace("sha256/", "sha256//"))).toBe(false);
	});
});
