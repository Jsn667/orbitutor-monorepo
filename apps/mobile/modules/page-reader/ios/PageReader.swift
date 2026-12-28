// Reads one public web page (D-030, docs/TRANSPORT-SECURITY.md): one GET over
// HTTPS, with no key, no cookie and no redirect. The name is looked up one
// time, each address is checked, and the connection goes to a checked address.
// No Expo here: tests/run-test.sh runs this file on macOS.
import Foundation
import Network
import Security

public enum PageReadFailure: String, Error {
  case badAddress = "bad-address"
  case notPublic = "not-public"
  case network
  case tooLarge = "too-large"
  case timeout
  case encoding
  case cancelled
}

public struct ReadPage {
  public let status: Int
  public let contentType: String
  public let location: String?
  public let text: String
}

/** What only the tests change. The app initializer always uses `live`. */
struct PageReaderNetwork {
  var port: UInt16 = 443
  var lookup: (String) -> [IPAddress] = PageReader.lookup
  /** The addresses that show the NAT64 prefix of the network. */
  var nat64: () -> [IPAddress] = { PageReader.lookup("ipv4only.arpa") }
  var allowed: (IPAddress) -> Bool
  var roots: [SecCertificate]?
  var maxBytes = 5 * 1024 * 1024
  var connectSeconds = 8.0

  /** With no list of the phone's own networks, no address is allowed. */
  static func live(own: [OwnNetwork]? = OwnNetwork.all()) -> PageReaderNetwork {
    PageReaderNetwork(allowed: { address in own.map { address.isPublic && !address.isNear($0) } ?? false })
  }
}

public final class PageReader: @unchecked Sendable {
  public static let maxSeconds = 30.0
  private static let maxHead = 64 * 1024
  private static let userAgent =
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/122.0.0.0 Safari/537.36"

  private let host: String
  private let path: String
  private let seconds: Double
  private let network: PageReaderNetwork
  private let queue = DispatchQueue(label: "page-reader")
  private var done: ((Result<ReadPage, PageReadFailure>) -> Void)?
  private var connection: NWConnection?
  private var addresses: [IPAddress] = []
  private var received = Data()
  private var head: PageHead?
  /** Keeps the reader alive until it gives its result. */
  private var running: PageReader?

  public convenience init(
    host: String, path: String, seconds: Double,
    done: @escaping (Result<ReadPage, PageReadFailure>) -> Void
  ) {
    self.init(host: host, path: path, seconds: seconds, network: .live(), done: done)
  }

  init(
    host: String, path: String, seconds: Double, network: PageReaderNetwork,
    done: @escaping (Result<ReadPage, PageReadFailure>) -> Void
  ) {
    self.host = host.lowercased()
    self.path = path
    self.seconds = seconds
    self.network = network
    self.done = done
  }

  public func start() {
    queue.async { [self] in
      running = self
      guard Self.isPublicName(host), path.hasPrefix("/"), path.utf8.allSatisfy({ (0x21...0x7e).contains($0) })
      else { return finish(.failure(.badAddress)) }
      let limit = seconds.isFinite ? min(max(seconds, 0), Self.maxSeconds) : Self.maxSeconds
      queue.asyncAfter(deadline: .now() + limit) { [weak self] in self?.finish(.failure(.timeout)) }
      DispatchQueue.global(qos: .userInitiated).async { [self] in
        let found = network.lookup(host)
        let known = found.contains { $0.bytes.count == 16 } ? network.nat64() : []
        queue.async { [self] in
          guard done != nil else { return }
          guard !found.isEmpty else { return finish(.failure(.network)) }
          // One address that is not public refuses the whole name.
          guard found.allSatisfy({ network.allowed($0) && $0.isPublic(behind: known) })
          else { return finish(.failure(.notPublic)) }
          addresses = found
          connectNext()
        }
      }
    }
  }

  public func cancel() {
    queue.async { [self] in finish(.failure(.cancelled)) }
  }

  /** A full name on the internet: not an IP address in any form, not a local name. */
  static func isPublicName(_ host: String) -> Bool {
    let labels = host.split(separator: ".", omittingEmptySubsequences: false)
    guard host.utf8.count <= 253, labels.count >= 2, let last = labels.last,
      labels.allSatisfy({ label in
        (1...63).contains(label.utf8.count)
          && label.utf8.allSatisfy {
            (0x61...0x7a).contains($0) || (0x30...0x39).contains($0) || $0 == 0x2d || $0 == 0x5f
          }
      })
    else { return false }
    // "127.1" and "0x7f.1" are IPv4 addresses for the system. No real top name starts with a digit.
    if let first = last.utf8.first, (0x30...0x39).contains(first) { return false }
    return last != "local" && last != "localhost"
  }

  /** All the addresses of a name, with no search domain of the local network. */
  static func lookup(_ host: String) -> [IPAddress] {
    var hints = addrinfo()
    hints.ai_socktype = SOCK_STREAM
    var first: UnsafeMutablePointer<addrinfo>?
    guard getaddrinfo(host + ".", "443", &hints, &first) == 0 else { return [] }
    defer { freeaddrinfo(first) }
    return sequence(first: first, next: { $0?.pointee.ai_next }).compactMap { item in
      item?.pointee.ai_addr.flatMap { IPAddress(UnsafePointer($0)) }
    }
  }

  private func finish(_ result: Result<ReadPage, PageReadFailure>) {
    guard let done else { return }
    self.done = nil
    running = nil
    connection?.stateUpdateHandler = nil
    connection?.cancel()
    connection = nil
    received = Data()
    done(result)
  }

  // MARK: - The connection

  private func parameters() -> NWParameters {
    let tls = NWProtocolTLS.Options()
    let options = tls.securityProtocolOptions
    sec_protocol_options_set_min_tls_protocol_version(options, .TLSv12)
    sec_protocol_options_set_tls_server_name(options, host)
    sec_protocol_options_add_tls_application_protocol(options, "http/1.1")
    sec_protocol_options_set_tls_resumption_enabled(options, false)
    sec_protocol_options_set_tls_tickets_enabled(options, false)
    let host = host
    let roots = network.roots
    sec_protocol_options_set_verify_block(
      options,
      { _, received, complete in
        let trust = sec_trust_copy_ref(received).takeRetainedValue()
        SecTrustSetPolicies(trust, SecPolicyCreateSSL(true, host as CFString))
        if let roots {
          SecTrustSetAnchorCertificates(trust, roots as CFArray)
          SecTrustSetAnchorCertificatesOnly(trust, true)
        }
        // A certificate can name an address for its issuer, also one at home. The
        // policies above set this value again, so this must come after them.
        guard SecTrustSetNetworkFetchAllowed(trust, false) == errSecSuccess else { return complete(false) }
        complete(SecTrustEvaluateWithError(trust, nil))
      }, DispatchQueue.global(qos: .userInitiated))
    let parameters = NWParameters(tls: tls)
    parameters.preferNoProxies = true
    return parameters
  }

  private func connectNext() {
    connection?.stateUpdateHandler = nil
    connection?.cancel()
    connection = nil
    guard !addresses.isEmpty else { return finish(.failure(.network)) }
    let bytes = Data(addresses.removeFirst().bytes)
    let target: NWEndpoint.Host? =
      bytes.count == 4 ? IPv4Address(bytes).map { .ipv4($0) } : IPv6Address(bytes).map { .ipv6($0) }
    guard let target, let port = NWEndpoint.Port(rawValue: network.port) else { return connectNext() }
    let next = NWConnection(host: target, port: port, using: parameters())
    connection = next
    var ready = false
    next.stateUpdateHandler = { [weak self, weak next] state in
      guard let self, let next, self.connection === next else { return }
      switch state {
      case .ready:
        ready = true
        self.send(on: next)
      // ".waiting": no route now, or the certificate is refused. Try the next address.
      case .waiting, .failed: if !ready { self.connectNext() } else { self.finish(.failure(.network)) }
      default: break
      }
    }
    next.start(queue: queue)
    queue.asyncAfter(deadline: .now() + network.connectSeconds) { [weak self, weak next] in
      guard let self, let next, self.connection === next, !ready else { return }
      self.connectNext()
    }
  }

  private func send(on connection: NWConnection) {
    let request =
      "GET \(path) HTTP/1.1\r\nHost: \(host)\r\nUser-Agent: \(Self.userAgent)\r\n"
      + "Accept: text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8\r\n"
      + "Accept-Language: en-US,en;q=0.9\r\nAccept-Encoding: identity\r\nConnection: close\r\n\r\n"
    connection.send(
      content: Data(request.utf8),
      completion: .contentProcessed { [weak self] error in
        if error != nil { self?.finish(.failure(.network)) }
      })
    receive(on: connection)
  }

  private func receive(on connection: NWConnection) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 64 * 1024) {
      [weak self] data, _, ended, error in
      guard let self, self.done != nil else { return }
      if let data { self.received.append(data) }
      do {
        if let page = try self.read(ended: ended || error != nil) { return self.finish(.success(page)) }
      } catch {
        return self.finish(.failure(error as? PageReadFailure ?? .network))
      }
      if ended || error != nil { return self.finish(.failure(.network)) }
      self.receive(on: connection)
    }
  }

  // MARK: - The answer

  /** The page when it is complete, or null while more must come. */
  private func read(ended: Bool) throws -> ReadPage? {
    while head == nil {
      guard let end = received.range(of: Data("\r\n\r\n".utf8)) else {
        if received.count > Self.maxHead { throw PageReadFailure.network }
        return nil
      }
      let next = try PageHead(received[..<end.lowerBound])
      received = Data(received[end.upperBound...])
      // 100 and 103 come before the real answer.
      if next.status >= 200 { head = next }
    }
    guard let head else { return nil }
    let type = head.fields["content-type"] ?? ""
    // Only the text of a good page is of use. Do not load the rest.
    guard (200..<300).contains(head.status), Self.isText(type) else { return page(head, type, Data()) }
    guard ["", "identity"].contains((head.fields["content-encoding"] ?? "").lowercased())
    else { throw PageReadFailure.encoding }
    if (head.fields["transfer-encoding"] ?? "").lowercased().contains("chunked") {
      let body = try PageHead.dechunk(received, limit: network.maxBytes)
      if body == nil && received.count > network.maxBytes * 2 { throw PageReadFailure.tooLarge }
      return body.map { page(head, type, $0) }
    }
    if let length = head.fields["content-length"] {
      guard let length = Int(length), length >= 0 else { throw PageReadFailure.network }
      guard length <= network.maxBytes else { throw PageReadFailure.tooLarge }
      return received.count >= length ? page(head, type, received.prefix(length)) : nil
    }
    guard received.count <= network.maxBytes else { throw PageReadFailure.tooLarge }
    return ended ? page(head, type, received) : nil
  }

  static func isText(_ type: String) -> Bool {
    let name = type.split(separator: ";").first.map { $0.trimmingCharacters(in: .whitespaces).lowercased() } ?? ""
    return name.isEmpty || name.hasPrefix("text/") || name.hasSuffix("json") || name.hasSuffix("xml")
      || name.hasSuffix("javascript") || name.hasSuffix("yaml")
  }

  private func page(_ head: PageHead, _ type: String, _ body: Data) -> ReadPage {
    ReadPage(
      status: head.status, contentType: type, location: head.fields["location"],
      text: Self.decode(body, type))
  }

  /** UTF-8, or the character set that the server names. */
  static func decode(_ body: Data, _ type: String) -> String {
    let lower = type.lowercased()
    if let at = lower.range(of: "charset=") {
      let name = lower[at.upperBound...].prefix { $0 != ";" }.trimmingCharacters(in: CharacterSet(charactersIn: "\"' "))
      let encoding = CFStringConvertIANACharSetNameToEncoding(name as CFString)
      if name != "utf-8", encoding != kCFStringEncodingInvalidId,
        let text = String(data: body, encoding: .init(rawValue: CFStringConvertEncodingToNSStringEncoding(encoding)))
      { return text }
    }
    return String(decoding: body, as: UTF8.self)
  }
}

/** The status and the headers of an HTTP/1.1 answer. */
struct PageHead {
  let status: Int
  let fields: [String: String]

  init(_ data: Data) throws {
    let lines = String(decoding: data, as: UTF8.self).components(separatedBy: "\r\n")
    let first = lines[0].split(separator: " ", maxSplits: 2)
    guard first.count >= 2, first[0].hasPrefix("HTTP/1."), let status = Int(first[1]),
      (100..<600).contains(status)
    else { throw PageReadFailure.network }
    self.status = status
    var fields: [String: String] = [:]
    for line in lines.dropFirst() {
      guard let colon = line.firstIndex(of: ":") else { continue }
      let name = line[..<colon].lowercased()
      if fields[name] == nil {
        fields[name] = line[line.index(after: colon)...].trimmingCharacters(in: .whitespaces)
      }
    }
    self.fields = fields
  }

  /** The body of a chunked answer, or null when more must come. */
  static func dechunk(_ data: Data, limit: Int) throws -> Data? {
    let bytes = Data(data)
    let newline = Data("\r\n".utf8)
    var out = Data()
    var at = 0
    while true {
      guard let end = bytes.range(of: newline, in: at..<bytes.count) else {
        // A size line is short.
        if bytes.count - at > 1024 { throw PageReadFailure.network }
        return nil
      }
      let line = String(decoding: bytes[at..<end.lowerBound], as: UTF8.self)
      let digits = line.prefix { $0 != ";" }.trimmingCharacters(in: .whitespaces)
      guard digits.count <= 8, !digits.hasPrefix("-"), !digits.hasPrefix("+"), let size = Int(digits, radix: 16)
      else { throw PageReadFailure.network }
      if size == 0 { return out }
      if out.count + size > limit { throw PageReadFailure.tooLarge }
      at = end.upperBound
      guard bytes.count >= at + size + 2 else { return nil }
      out.append(bytes[at..<(at + size)])
      guard bytes[(at + size)..<(at + size + 2)] == newline else { throw PageReadFailure.network }
      at += size + 2
    }
  }
}
