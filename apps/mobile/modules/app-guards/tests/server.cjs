// The counters of run-test.sh, all on this Mac: a TLS server that counts the
// connections that name another host, and for each page its own UDP port, TCP
// port and name. WebRTC and the name service repeat a packet after the page is
// gone, so two pages must not share a counter. A name with the end ".local"
// goes to the local network as a multicast question, so this process can see
// each lookup.
const dgram = require("node:dgram");
const fs = require("node:fs");
const https = require("node:https");
const net = require("node:net");
const [, , key, cert] = process.argv;
let named = 0;
/** The packets, connections and lookups of each page number and name. */
const hits = {};
const hit = (name) => (hits[name] = (hits[name] ?? 0) + 1);
const server = https.createServer(
	{
		key: fs.readFileSync(key),
		cert: fs.readFileSync(cert),
		SNICallback: (name, done) => {
			if (name.endsWith("nip.io")) named++;
			done(null);
		},
	},
	(request, response) => {
		request.resume();
		request.on("end", () => {
			response.writeHead(200, { "Content-Type": "application/json" });
			const counts = { named, ...hits };
			response.end(request.url === "/hits" ? JSON.stringify(counts) : '{"reply":"yes"}');
		});
	},
);
server.on("tlsClientError", () => {});
const PAGES = 80;
const ports = Array.from({ length: PAGES }, (_, page) => [
	dgram.createSocket("udp4").on("message", () => hit(page)),
	net.createServer((socket) => {
		hit(page);
		socket.on("error", () => {}).on("data", () => socket.destroy());
	}),
]).flat();
const names = dgram.createSocket({ type: "udp4", reuseAddr: true });
names.on("message", (message) => {
	const question = (message[2] & 0x80) === 0;
	const [, name] = /((?:evil)?guard-\w+)/.exec(message.toString("latin1")) ?? [];
	if (question && name) hit(name.replace(/^guard-(?=\d)/, ""));
});
names.bind(5353, async () => {
	names.addMembership("224.0.0.251");
	const all = [server, ...ports];
	for (const one of all)
		await new Promise((done) =>
			one instanceof dgram.Socket
				? one.bind(0, "127.0.0.1", done)
				: one.listen(0, "127.0.0.1", done),
		);
	console.log(all.map((one) => one.address().port).join(" "));
});
