// A raw TLS server for run-test.sh: each path gives one exact answer.
const { Buffer } = require("node:buffer");
const tls = require("node:tls");
const fs = require("node:fs");
const [, , key, cert] = process.argv;
let requests = 0;
let last = "";
const ok = (body, more = "") =>
	`HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=utf-8\r\nContent-Length: ${Buffer.byteLength(body)}\r\n${more}\r\n${body}`;
const answers = {
	"/page": () => ok("<p>Tides é</p>", "Set-Cookie: track=1\r\n"),
	"/last": () => ok(last),
	"/count": () => ok(String(requests)),
	"/latin": () =>
		Buffer.concat([
			Buffer.from("HTTP/1.1 200 OK\r\nContent-Type: text/html; charset=ISO-8859-1\r\n\r\n"),
			Buffer.from([0xe9]),
		]),
	"/redirect": () =>
		"HTTP/1.1 302 Found\r\nLocation: https://192.168.1.1/admin\r\nContent-Length: 9\r\n\r\nsomewhere",
	"/chunked": () =>
		"HTTP/1.1 103 Early Hints\r\nLink: x\r\n\r\nHTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n4\r\nTide\r\n3;x=y\r\ns 2\r\n0\r\n\r\n",
	"/big-chunk": () =>
		"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\nffffff\r\nx",
	"/bad-chunk": () =>
		"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nTransfer-Encoding: chunked\r\n\r\n-1\r\nx\r\n",
	"/big": () => "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 99999999\r\n\r\nx",
	"/no-length": () => `HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\n\r\n${"x".repeat(300_000)}`,
	"/short": () => "HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Length: 50\r\n\r\nhalf",
	"/gzip": () =>
		"HTTP/1.1 200 OK\r\nContent-Type: text/plain\r\nContent-Encoding: gzip\r\nContent-Length: 1\r\n\r\nx",
	"/pdf": () =>
		"HTTP/1.1 200 OK\r\nContent-Type: application/pdf\r\nContent-Length: 99999999\r\n\r\n%PDF",
	"/not-http": () => "SSH-2.0-OpenSSH\r\n\r\n",
	"/hang": () => null,
};
const server = tls.createServer(
	{ key: fs.readFileSync(key), cert: fs.readFileSync(cert) },
	(socket) => {
		socket.on("error", () => {});
		socket.once("data", (data) => {
			const text = data.toString();
			const path = text.split(" ")[1];
			requests++;
			if (path !== "/last" && path !== "/count") last = text;
			const answer = answers[path]?.();
			if (answer) socket.end(answer);
		});
	},
);
server.on("tlsClientError", () => {});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
