// Run: modules/loopback-auth/tests/run-test.sh (main.swift: top-level code)
import Foundation

func check(_ ok: Bool, _ name: String) {
  print(ok ? "ok: \(name)" : "FAIL: \(name)")
  if !ok { exit(1) }
}

// 1. RS256 against a token that Node signed.
let args = CommandLine.arguments
func bytes(_ i: Int) -> Data { Data(base64Encoded: args[i])! }
check(RS256.verify(Data("header.payload".utf8), signature: bytes(1), modulus: bytes(2), exponent: bytes(3)), "a right signature passes")
check(!RS256.verify(Data("header.changed".utf8), signature: bytes(1), modulus: bytes(2), exponent: bytes(3)), "a changed token fails")

// 2. The return address.
final class NoRedirect: NSObject, URLSessionTaskDelegate {
  func urlSession(_: URLSession, task _: URLSessionTask, willPerformHTTPRedirection _: HTTPURLResponse, newRequest _: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
    completionHandler(nil)
  }
}
let session = URLSession(configuration: .ephemeral, delegate: NoRedirect(), delegateQueue: nil)
func get(_ url: String, method: String = "GET") -> (Int, String?) {
  let wait = DispatchSemaphore(value: 0)
  nonisolated(unsafe) var out: (Int, String?) = (0, nil)
  var request = URLRequest(url: URL(string: url)!, timeoutInterval: 5)
  request.httpMethod = method
  session.dataTask(with: request) { _, response, _ in
    if let http = response as? HTTPURLResponse { out = (http.statusCode, http.value(forHTTPHeaderField: "Location")) }
    wait.signal()
  }.resume()
  wait.wait()
  return out
}

nonisolated(unsafe) var callbacks: [String] = []
let server = LoopbackServer(state: "s1", returnURL: "orbitutor://settings") { callbacks.append($0) }
let started = DispatchSemaphore(value: 0)
nonisolated(unsafe) var port: UInt16 = 0
server.start { port = $0 ?? 0; started.signal() }
started.wait()
check(port > 0, "the server starts on port \(port)")
let base = "http://127.0.0.1:\(port)"
check(get("\(base)/auth/callback?code=c&state=wrong").0 == 400, "a wrong state is refused")
check(get("\(base)/auth/callback?code=c&state=s1&state=s1").0 == 400, "a double state is refused")
check(get("\(base)/other?code=c&state=s1").0 == 404, "another path is refused")
check(get("\(base)/auth/callback?code=c&state=s1", method: "POST").0 == 404, "another method is refused")
check(get("http://localhost:\(port)/auth/callback?code=c&state=s1").0 != 302, "another host name is refused")
check(callbacks.isEmpty, "no refused request reaches the app")
server.restart()
Thread.sleep(forTimeInterval: 0.5)
let good = get("\(base)/auth/callback?code=c&state=s1")
check(good.0 == 302 && good.1 == "orbitutor://settings", "after a restart on the same port, the answer opens the app")
check(callbacks == ["\(base)/auth/callback?code=c&state=s1"], "the app gets the full address")
check(get("\(base)/auth/callback?code=c&state=s1").0 == 404, "a second answer is refused")
server.stop()
Thread.sleep(forTimeInterval: 0.2)
check(get("\(base)/auth/callback?code=c&state=s1").0 == 0, "after stop, the port is closed")
