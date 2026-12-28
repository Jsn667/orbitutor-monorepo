// The address in the hostile certificate of run-test.sh: it gives the issuer and
// counts the loads. The system loads an issuer only from port 80.
const http = require("node:http");
const fs = require("node:fs");
const issuer = fs.readFileSync(process.argv[2]);
let loads = 0;
const server = http.createServer((request, response) => {
	if (request.url === "/count") return response.end(String(loads));
	loads++;
	response.writeHead(200, { "Content-Type": "application/pkix-cert" });
	response.end(issuer);
});
server.listen(80, "0.0.0.0", () => console.log("ready"));
