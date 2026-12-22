// The return address of an OAuth sign-in: a small HTTP server on 127.0.0.1.
// It accepts ONE request: GET /auth/callback with the expected `state`. The
// answer sends the browser to `returnURL`, a link of the app, so that the
// sign-in sheet closes. The link never carries the code.
import Foundation
import Network

public final class LoopbackServer: @unchecked Sendable {
  public static let path = "/auth/callback"
  private static let maxRequest = 16 * 1024

  private let state: String
  private let returnURL: String
  private let onCallback: @Sendable (String) -> Void
  // All fields below are used only on this queue.
  private let queue = DispatchQueue(label: "orbitutor.loopback-auth")
  private var listener: NWListener?
  private var port: NWEndpoint.Port = .any
  private var consumed = false
  private var stopped = false

  public init(state: String, returnURL: String, onCallback: @escaping @Sendable (String) -> Void) {
    self.state = state
    self.returnURL = returnURL
    self.onCallback = onCallback
  }

  /// Starts the server on a free port and gives the port, or nil when it cannot start.
  public func start(_ done: @escaping @Sendable (UInt16?) -> Void) {
    queue.async { self.listen(done) }
  }

  /// iOS can stop the sockets of an app in the background (for example, when
  /// the user reads a code in Mail). This opens the same port again.
  public func restart() {
    queue.async {
      guard !self.stopped, !self.consumed, self.port != .any else { return }
      guard let old = self.listener else { return self.listen { _ in } }
      self.listener = nil
      old.stateUpdateHandler = { state in
        if case .cancelled = state { self.listen { _ in } }
      }
      old.cancel()
    }
  }

  public func stop() {
    queue.async {
      self.stopped = true
      self.listener?.cancel()
      self.listener = nil
    }
  }

  private func listen(_ done: @escaping @Sendable (UInt16?) -> Void) {
    guard !stopped else { return done(nil) }
    let parameters = NWParameters.tcp
    parameters.allowLocalEndpointReuse = true
    parameters.requiredLocalEndpoint = .hostPort(host: .ipv4(.loopback), port: port)
    guard let listener = try? NWListener(using: parameters) else { return done(nil) }
    self.listener = listener
    var answered = false
    listener.stateUpdateHandler = { [weak self, weak listener] state in
      guard !answered else { return }
      switch state {
      case .ready:
        answered = true
        if let port = listener?.port { self?.port = port }
        done(listener?.port?.rawValue)
      case .failed, .cancelled, .waiting:
        answered = true
        listener?.cancel()
        done(nil)
      default:
        break
      }
    }
    listener.newConnectionHandler = { [weak self] connection in
      guard let self else { return connection.cancel() }
      connection.start(queue: self.queue)
      self.read(connection, Data())
      // A browser can open a connection and send nothing.
      self.queue.asyncAfter(deadline: .now() + 15) { connection.cancel() }
    }
    listener.start(queue: queue)
  }

  private func read(_ connection: NWConnection, _ received: Data) {
    connection.receive(minimumIncompleteLength: 1, maximumLength: 4096) { [weak self] data, _, isComplete, error in
      guard let self, let data, error == nil else { return connection.cancel() }
      let all = received + data
      if all.range(of: Data("\r\n\r\n".utf8)) != nil {
        self.answer(connection, String(decoding: all, as: UTF8.self))
      } else if isComplete || all.count > Self.maxRequest {
        connection.cancel()
      } else {
        self.read(connection, all)
      }
    }
  }

  private func answer(_ connection: NWConnection, _ request: String) {
    let lines = request.components(separatedBy: "\r\n")
    let first = lines[0].split(separator: " ")
    let hosts = lines.dropFirst().filter { $0.lowercased().hasPrefix("host:") }
      .map { $0.dropFirst(5).trimmingCharacters(in: .whitespaces) }
    let origin = "127.0.0.1:\(port.rawValue)"
    guard !consumed, first.count == 3, first[0] == "GET", hosts == [origin],
      let url = URLComponents(string: "http://\(origin)\(first[1])"), url.path == Self.path
    else { return send(connection, "404 Not Found") }
    // A request with a wrong state does not use up the sign-in.
    let states = (url.queryItems ?? []).filter { $0.name == "state" }.map { $0.value ?? "" }
    guard states == [state] else { return send(connection, "400 Bad Request") }
    consumed = true
    onCallback("http://\(origin)\(first[1])")
    send(connection, "302 Found", ["Location: \(returnURL)"])
  }

  private func send(_ connection: NWConnection, _ status: String, _ headers: [String] = []) {
    let head = ["HTTP/1.1 \(status)", "Content-Length: 0", "Cache-Control: no-store", "Referrer-Policy: no-referrer", "Connection: close"] + headers
    let data = Data((head.joined(separator: "\r\n") + "\r\n\r\n").utf8)
    connection.send(content: data, completion: .contentProcessed { _ in connection.cancel() })
  }
}
