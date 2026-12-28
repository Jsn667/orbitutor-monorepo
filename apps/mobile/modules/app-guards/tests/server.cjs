// A local TLS server for run-test.sh. It counts the connections that name another host.
const https = require("node:https");
const fs = require("node:fs");
const [, , key, cert] = process.argv;
let hits = 0;
const server = https.createServer(
	{
		key: fs.readFileSync(key),
		cert: fs.readFileSync(cert),
		SNICallback: (name, done) => {
			if (name.endsWith("nip.io")) hits++;
			done(null);
		},
	},
	(request, response) => {
		request.resume();
		request.on("end", () => {
			response.writeHead(200, { "Content-Type": "application/json" });
			response.end(request.url === "/hits" ? String(hits) : '{"reply":"yes"}');
		});
	},
);
server.on("tlsClientError", () => {});
server.listen(0, "127.0.0.1", () => console.log(server.address().port));
