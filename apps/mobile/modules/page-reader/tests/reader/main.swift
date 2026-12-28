import Foundation
import Security

setvbuf(stdout, nil, _IONBF, 0)
var failures = 0
func check(_ name: String, _ ok: Bool, _ detail: Any = "") {
  print(ok ? "ok   \(name)" : "FAIL \(name) \(detail)")
  if !ok { failures += 1 }
}

// MARK: - Addresses

for text in ["8.8.8.8", "172.15.0.1", "172.32.0.1", "100.63.0.1", "2606:4700::1111", "64:ff9b::808:808"] {
  check("public: \(text)", IPAddress(text)!.isPublic)
}
for text in [
  "0.0.0.0", "10.1.2.3", "100.64.0.1", "100.127.9.9", "127.0.0.1", "169.254.169.254", "172.16.0.1",
  "172.31.255.255", "192.168.1.1", "192.0.0.1", "198.19.0.1", "224.0.0.1", "255.255.255.255",
  "::", "::1", "::ffff:192.168.1.1", "::ffff:8.8.8.8", "::7f00:1", "fe80::1", "fec0::1", "fd00::1",
  "ff02::1", "64:ff9b::c0a8:101", "64:ff9b::7f00:1", "64:ff9b:1::808:808", "2001:db8::1", "2001:0:1::1",
  "2002:c0a8:101::1", "100::1",
] {
  check("not public: \(text)", !IPAddress(text)!.isPublic)
}
check("a network with no list refuses all", !PageReaderNetwork.live(own: nil).allowed(IPAddress("8.8.8.8")!))
check("a network with a list allows a public address", PageReaderNetwork.live(own: []).allowed(IPAddress("8.8.8.8")!))

// The name ipv4only.arpa (192.0.0.170) behind a NAT64 prefix of the network itself.
for (known, target, ok) in [
  ("2001:67c:2b0:db32:0:1:c000:aa", "2001:67c:2b0:db32:0:1:c0a8:101", false),
  ("2001:67c:2b0:db32:0:1:c000:aa", "2001:67c:2b0:db32:0:1:808:808", true),
  ("2a00:1111:c000:aa::", "2a00:1111:c0a8:101::", false),
  ("2a00:1111:2222:3333:c0:0:aa00:0", "2a00:1111:2222:3333:c0:a801:100:0", false),
  ("2a00:1111:2222:3333:c0:0:aa00:0", "2a00:1111:2222:4444:c0:a801:100:0", true),
] {
  let translated = [IPAddress("192.0.0.170")!, IPAddress(known)!]
  check("NAT64 \(known) \(target)", IPAddress(target)!.isPublic(behind: translated) == ok)
}

let home = [
  OwnNetwork(address: IPAddress("2600:1700:abcd:1::5")!, prefix: 64),
  OwnNetwork(address: IPAddress("203.1.113.20")!, prefix: 24),
]
check("a device at home with a public IPv6 address", IPAddress("2600:1700:abcd:9::1")!.isNear(home))
check("another IPv6 network", !IPAddress("2600:1700:abce:1::1")!.isNear(home))
check("the phone's own public IPv4 network", IPAddress("203.1.113.1")!.isNear(home))
check("another IPv4 network", !IPAddress("203.1.114.1")!.isNear(home))
let own = OwnNetwork.all()
check("reads the networks of this device", own?.contains { $0.address == IPAddress("127.0.0.1") && $0.prefix == 8 } == true, own as Any)
check("the live rule refuses this device", !PageReaderNetwork.live().allowed(IPAddress("127.0.0.1")!))

for name in ["example.com", "a-b.example.co.uk", "xn--bcher-kva.example"] {
  check("name: \(name)", PageReader.isPublicName(name))
}
for name in [
  "localhost", "router", "printer.local", "x.localhost", "127.0.0.1", "127.1", "0x7f.0x1", "example.com.",
  ".com", "a..com", "exa mple.com", "example.com\r\nX: y", "[::1]", "",
] {
  check("not a name: \(name.debugDescription)", !PageReader.isPublicName(name))
}

// MARK: - The reader

let port = UInt16(CommandLine.arguments[1])!
let root = SecCertificateCreateWithData(nil, try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[2])) as CFData)!
let local = IPAddress("127.0.0.1")!
/** A server whose certificate has no issuer: the certificate names an address for it. */
let hostilePort = UInt16(CommandLine.arguments[3])!
let hostile = SecCertificateCreateWithData(nil, try! Data(contentsOf: URL(fileURLWithPath: CommandLine.arguments[4])) as CFData)!
func issuerLoads() -> Int { Int(try! String(contentsOf: URL(string: "http://127.0.0.1/count")!, encoding: .utf8))! }

func network() -> PageReaderNetwork {
  var network = PageReaderNetwork(allowed: { _ in true })
  network.port = port
  network.lookup = { _ in [local] }
  network.roots = [root]
  network.maxBytes = 200_000
  network.connectSeconds = 2
  return network
}

func read(
  _ path: String, host: String = "pages.example.com", seconds: Double = 5,
  _ change: (inout PageReaderNetwork) -> Void = { _ in }, cancelAfter: Double? = nil
) -> Result<ReadPage, PageReadFailure> {
  var settings = network()
  change(&settings)
  let wait = DispatchSemaphore(value: 0)
  var result: Result<ReadPage, PageReadFailure> = .failure(.network)
  let reader = PageReader(host: host, path: path, seconds: seconds, network: settings) {
    result = $0
    wait.signal()
  }
  reader.start()
  if let cancelAfter {
    DispatchQueue.global().asyncAfter(deadline: .now() + cancelAfter) { reader.cancel() }
  }
  if wait.wait(timeout: .now() + 20) == .timedOut { check("ends: \(path)", false) }
  return result
}
func text(_ result: Result<ReadPage, PageReadFailure>) -> String? { try? result.get().text }
func failure(_ result: Result<ReadPage, PageReadFailure>) -> PageReadFailure? {
  if case .failure(let failure) = result { return failure }
  return nil
}

let good = read("/page")
check("reads a page", text(good) == "<p>Tides é</p>", good)
check("gives the type", (try? good.get().contentType) == "text/html; charset=utf-8")
let sent = text(read("/last")) ?? ""
check("sends the host", sent.contains("Host: pages.example.com\r\n"), sent)
let names = sent.components(separatedBy: "\r\n").dropFirst().compactMap { $0.split(separator: ":").first }.map(String.init)
check(
  "sends only the fixed headers",
  names == ["Host", "User-Agent", "Accept", "Accept-Language", "Accept-Encoding", "Connection"], names)
check("reads another character set", text(read("/latin")) == "é")
check("reads chunks, after an early answer", text(read("/chunked")) == "Tides 2", read("/chunked"))
let redirect = read("/redirect")
check("gives a redirect and does not follow it", (try? redirect.get().location) == "https://192.168.1.1/admin", redirect)
check("gives no text with a redirect", text(redirect) == "")
let pdf = read("/pdf")
check("does not load a file that is not text", text(pdf) == "" && (try? pdf.get().contentType) == "application/pdf", pdf)

check("stops at the size limit: length", failure(read("/big")) == .tooLarge)
check("stops at the size limit: chunk", failure(read("/big-chunk")) == .tooLarge)
check("stops at the size limit: no length", failure(read("/no-length")) == .tooLarge)
check("refuses half a page", failure(read("/short")) == .network)
check("refuses a bad chunk", failure(read("/bad-chunk")) == .network)
check("refuses a compressed page", failure(read("/gzip")) == .encoding)
check("refuses an answer that is not HTTP", failure(read("/not-http")) == .network)
check("stops at the time limit", failure(read("/hang", seconds: 0.5)) == .timeout)
check("stops when it is cancelled", failure(read("/hang", cancelAfter: 0.3)) == .cancelled)

let before = text(read("/count"))!
check("refuses a private address", failure(read("/page", { $0.allowed = { $0.isPublic } })) == .notPublic)
check(
  "refuses a name with one private address",
  failure(read("/page", { $0.allowed = { $0.isPublic }; $0.lookup = { _ in [IPAddress("8.8.8.8")!, local] } })) == .notPublic)
check("refuses a certificate for another name", failure(read("/page", host: "other.example.com")) == .network)
check("refuses an unknown certificate", failure(read("/page", { $0.roots = nil })) == .network)
check("refuses a certificate with no issuer", failure(read("/page", { $0.port = hostilePort })) == .network)
check("loads nothing from an address in a certificate", issuerLoads() == 0, issuerLoads())
var ordinary: SecTrust?
SecTrustCreateWithCertificates(hostile, SecPolicyCreateSSL(true, "pages.example.com" as CFString), &ordinary)
_ = SecTrustEvaluateWithError(ordinary!, nil)
check("control: an ordinary check loads from that address", issuerLoads() > 0)
check(
  "refuses a name behind the network's own NAT64",
  failure(read("/page", {
    $0.lookup = { _ in [IPAddress("2001:67c:2b0:db32:0:1:c0a8:101")!] }
    $0.nat64 = { [IPAddress("2001:67c:2b0:db32:0:1:c000:aa")!] }
  })) == .notPublic)
check("refuses a path with a line break", failure(read("/page\r\nCookie: a=b")) == .badAddress)
check("refuses a path that is a host", failure(read("page")) == .badAddress)
check("refuses a name with no address", failure(read("/page", { $0.lookup = { _ in [] } })) == .network)
check("sent no request for a refusal", Int(text(read("/count"))!)! == Int(before)! + 1)
check(
  "tries the next address",
  text(read("/page", seconds: 10, { $0.lookup = { _ in [IPAddress("127.0.0.9")!, local] } })) == "<p>Tides é</p>")

let alone = DispatchSemaphore(value: 0)
PageReader(host: "pages.example.com", path: "/page", seconds: 5, network: network()) { _ in alone.signal() }.start()
check("gives a result when nothing else holds the reader", alone.wait(timeout: .now() + 8) == .success)

print(failures == 0 ? "All page reader checks passed." : "\(failures) checks failed.")
exit(failures == 0 ? 0 : 1)
