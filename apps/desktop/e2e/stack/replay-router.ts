/**
 * A tiny stand-in for the Fly proxy in front of the hosted instances.
 *
 * Emulates the parts of `fly-replay` the lease design depends on (spike:
 * docs/web-app/spikes/ws03-fly-replay.md):
 *   - a request goes to one instance (`fly-force-instance-id` if it names a
 *     live one, else the picker, round-robin by default; a refused
 *     connection moves on to the next live instance, like Fly's balancer);
 *   - a response with `fly-replay: instance=<id>[;state=..][;timeout=..][;fallback=force_self]`
 *     is not sent to the client: the original request is re-sent to <id>
 *     with `fly-replay-src: instance=<src>;region=..;t=..;state=..`;
 *   - a replayed request body over 1 MB gets a 502 (Fly holds bodies only
 *     briefly; uploads go through presigned R2 PUTs instead);
 *   - when <id> is down or unknown and `fallback=force_self` is set, the
 *     request goes back to the origin instance with
 *     `fly-replay-failed: instance=<id>;reason=no_candidate`; without the
 *     fallback the client gets a 502 (the real Fly error is still to be
 *     measured on staging);
 *   - at most 10 replays per request, then a 502.
 *
 * WebSocket upgrades (Next's dev HMR socket; the browser's client runtime
 * needs it to hydrate under `next dev`) are piped, without replay, to the
 * instance that served the most recent HTML document: a page whose HMR
 * socket reaches the other dev server sees a different server session and
 * reloads itself. (Harness-only; concurrent browser pages on different
 * instances can still race.)
 *
 * Every final response carries `x-e2e-served-by: <instance>` and
 * `x-e2e-route: a>b>…`, and the router records each request's hops.
 */
import http from "node:http";
import net, { type AddressInfo, type Socket } from "node:net";
import { FLY } from "../contracts.ts";

export interface RouterTarget {
	id: string;
	host?: string;
	port: number;
}

export interface Hop {
	instance: string;
	status: number | "down";
	replayTo?: string;
	replayFailed?: boolean;
}

export interface RoutedRequest {
	method: string;
	path: string;
	hops: Hop[];
	final: number;
}

export type Picker = (req: http.IncomingMessage, live: string[]) => string | undefined;

export interface ReplayRouter {
	url: string;
	port: number;
	/** Every routed request, oldest first. */
	log: RoutedRequest[];
	setTargets(targets: RouterTarget[]): void;
	setPicker(picker: Picker | undefined): void;
	close(): Promise<void>;
}

export interface ReplayHeader {
	instance?: string;
	region?: string;
	state?: string;
	timeout?: string;
	fallback?: string;
	elsewhere?: boolean;
}

/** Parse `fly-replay: instance=abc;state=x;timeout=5s;fallback=force_self`. */
export function parseFlyReplay(value: string): ReplayHeader {
	const out: ReplayHeader = {};
	for (const part of value.split(";")) {
		const [rawKey, ...rest] = part.split("=");
		const key = rawKey?.trim().toLowerCase();
		const val = rest.join("=").trim();
		if (key === "instance") out.instance = val;
		else if (key === "region") out.region = val;
		else if (key === "state") out.state = val;
		else if (key === "timeout") out.timeout = val;
		else if (key === "fallback") out.fallback = val;
		else if (key === "elsewhere") out.elsewhere = val === "true";
	}
	return out;
}

const HOP_BY_HOP = new Set(["connection", "keep-alive", "proxy-connection", "transfer-encoding", "upgrade", "te", "trailer"]);

function readBody(req: http.IncomingMessage): Promise<Buffer> {
	return new Promise((resolve, reject) => {
		const parts: Buffer[] = [];
		req.on("data", (c: Buffer) => parts.push(c));
		req.on("end", () => resolve(Buffer.concat(parts)));
		req.on("error", reject);
	});
}

interface Attempt {
	res?: http.IncomingMessage;
	down?: boolean;
}

export async function startReplayRouter(options: { targets?: RouterTarget[]; port?: number; region?: string; picker?: Picker } = {}): Promise<ReplayRouter> {
	let targets = new Map<string, RouterTarget>();
	const down = new Set<string>();
	let picker = options.picker;
	let rr = 0;
	const region = options.region ?? "e2e";
	const log: RoutedRequest[] = [];
	const sockets = new Set<Socket>();
	const setTargets = (list: RouterTarget[]) => {
		targets = new Map(list.map((t) => [t.id, t]));
		down.clear();
	};
	setTargets(options.targets ?? []);

	function send(target: RouterTarget, req: http.IncomingMessage, body: Buffer, extra: Record<string, string>, clientIp: string): Promise<Attempt> {
		return new Promise((resolve) => {
			const headers: http.OutgoingHttpHeaders = {};
			for (const [k, v] of Object.entries(req.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) headers[k] = v;
			delete headers[FLY.replaySrc];
			delete headers[FLY.replayFailed];
			headers["content-length"] = String(body.length);
			const prior = req.headers["x-forwarded-for"];
			headers["x-forwarded-for"] = prior ? `${prior}, ${clientIp}` : clientIp;
			headers["x-forwarded-proto"] ??= "http";
			headers["fly-client-ip"] = clientIp;
			headers["fly-region"] = region;
			Object.assign(headers, extra);
			const out = http.request({ host: target.host ?? "127.0.0.1", port: target.port, method: req.method, path: req.url, headers });
			out.on("response", (res) => {
				down.delete(target.id);
				resolve({ res });
			});
			out.on("error", (err: NodeJS.ErrnoException) => {
				if (["ECONNREFUSED", "ECONNRESET", "EHOSTUNREACH", "EPIPE"].includes(err.code ?? "")) down.add(target.id);
				resolve({ down: true });
			});
			out.end(body);
		});
	}

	const live = () => [...targets.keys()].filter((id) => !down.has(id));
	let lastDocument: string | undefined;

	function firstChoice(req: http.IncomingMessage): string[] {
		const ids = [...targets.keys()];
		const forced = req.headers[FLY.forceInstance];
		const order: string[] = [];
		if (typeof forced === "string" && targets.has(forced)) order.push(forced);
		const picked = picker?.(req, live());
		if (picked && targets.has(picked)) order.push(picked);
		for (let i = 0; i < ids.length; i++) order.push(ids[(rr + i) % ids.length]!);
		rr = (rr + 1) % Math.max(1, ids.length);
		return [...new Set(order)];
	}

	function fail(res: http.ServerResponse, status: number, reason: string, route: string[]) {
		res.writeHead(status, { "content-type": "text/plain", "x-e2e-router": reason, "x-e2e-route": route.join(">") });
		res.end(`replay router: ${reason}\n`);
	}

	const server = http.createServer(async (req, res) => {
		const entry: RoutedRequest = { method: req.method ?? "GET", path: req.url ?? "/", hops: [], final: 0 };
		log.push(entry);
		const clientIp = req.socket.remoteAddress ?? "127.0.0.1";
		const route: string[] = [];
		const finish = (status: number) => (entry.final = status);
		let body: Buffer;
		try {
			body = await readBody(req);
		} catch {
			return;
		}

		// First hop: any live machine.
		let attempt: Attempt = {};
		let current = "";
		for (const id of firstChoice(req)) {
			attempt = await send(targets.get(id)!, req, body, {}, clientIp);
			route.push(id);
			if (attempt.res) {
				current = id;
				break;
			}
			entry.hops.push({ instance: id, status: "down" });
		}
		if (!attempt.res) {
			finish(503);
			return fail(res, 503, "no-live-instance", route);
		}

		let replays = 0;
		for (;;) {
			const upstream: http.IncomingMessage = attempt.res!;
			const header = upstream.headers[FLY.replay];
			const hop: Hop = { instance: current, status: upstream.statusCode ?? 0 };
			entry.hops.push(hop);
			if (typeof header !== "string") {
				const headers: http.OutgoingHttpHeaders = {};
				for (const [k, v] of Object.entries(upstream.headers)) if (!HOP_BY_HOP.has(k) && v !== undefined) headers[k] = v;
				if (String(upstream.headers["content-type"] ?? "").startsWith("text/html")) lastDocument = current;
				headers["x-e2e-served-by"] = current;
				headers["x-e2e-route"] = route.join(">");
				res.writeHead(upstream.statusCode ?? 502, headers);
				res.flushHeaders();
				upstream.pipe(res);
				res.on("close", () => upstream.destroy());
				finish(upstream.statusCode ?? 502);
				return;
			}
			upstream.resume();
			const replay = parseFlyReplay(header);
			hop.replayTo = replay.instance;
			replays++;
			if (replays > FLY.maxReplays) {
				finish(502);
				return fail(res, 502, "too-many-replays", route);
			}
			if (body.length > FLY.maxReplayBodyBytes) {
				finish(502);
				return fail(res, 502, "replay-body-too-large", route);
			}
			const origin = current;
			const src = `instance=${origin};region=${region};t=${Date.now() * 1000}${replay.state ? `;state=${replay.state}` : ""}`;
			const target = replay.instance ? targets.get(replay.instance) : undefined;
			let next: Attempt = { down: true };
			if (target) next = await send(target, req, body, { [FLY.replaySrc]: src }, clientIp);
			if (next.res) {
				current = target!.id;
				route.push(current);
				attempt = next;
				continue;
			}
			if (target) entry.hops.push({ instance: target.id, status: "down" });
			if (replay.fallback !== "force_self") {
				finish(502);
				return fail(res, 502, "replay-target-unavailable", route);
			}
			hop.replayFailed = true;
			const back = await send(targets.get(origin)!, req, body, { [FLY.replayFailed]: `instance=${replay.instance ?? ""};reason=no_candidate` }, clientIp);
			if (!back.res) {
				finish(503);
				return fail(res, 503, "origin-gone-during-fallback", route);
			}
			route.push(origin);
			attempt = back;
		}
	});
	server.on("upgrade", (req: http.IncomingMessage, client: Socket, head: Buffer) => {
		const order = [...new Set([...(lastDocument ? [lastDocument] : []), ...firstChoice(req)])].filter((id) => !down.has(id));
		const tryNext = (i: number) => {
			const target = targets.get(order[i] ?? "");
			if (!target) {
				client.end("HTTP/1.1 503 Service Unavailable\r\n\r\n");
				return;
			}
			const upstream = net.connect(target.port, target.host ?? "127.0.0.1");
			let connected = false;
			upstream.once("connect", () => {
				connected = true;
				sockets.add(upstream);
				upstream.on("close", () => sockets.delete(upstream));
				const lines = [`${req.method} ${req.url} HTTP/${req.httpVersion}`];
				for (let k = 0; k < req.rawHeaders.length; k += 2) lines.push(`${req.rawHeaders[k]}: ${req.rawHeaders[k + 1]}`);
				upstream.write(`${lines.join("\r\n")}\r\n\r\n`);
				if (head.length) upstream.write(head);
				client.pipe(upstream).pipe(client);
			});
			upstream.on("error", () => {
				if (!connected) tryNext(i + 1);
				else client.destroy();
			});
			client.on("error", () => upstream.destroy());
			client.on("close", () => upstream.destroy());
		};
		tryNext(0);
	});
	server.on("connection", (socket) => {
		sockets.add(socket);
		socket.on("close", () => sockets.delete(socket));
	});
	await new Promise<void>((resolve, reject) => {
		server.once("error", reject);
		server.listen(options.port ?? 0, "127.0.0.1", () => resolve());
	});
	const { port } = server.address() as AddressInfo;
	return {
		url: `http://localhost:${port}`,
		port,
		log,
		setTargets,
		setPicker: (p) => {
			picker = p;
		},
		close() {
			for (const s of sockets) s.destroy();
			return new Promise((resolve) => server.close(() => resolve()));
		},
	};
}
