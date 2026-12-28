import AppKit
import Foundation
import WebKit

var failures = 0
func check(_ name: String, _ ok: Bool, _ detail: Any = "") {
  print(ok ? "ok   \(name)" : "FAIL \(name) \(detail)")
  if !ok { failures += 1 }
}
let port = CommandLine.arguments[1]
let folder = URL(fileURLWithPath: CommandLine.arguments[2])
let key = "made-up-key-0123456789"

// MARK: - The URL cache

final class Trusting: NSObject, URLSessionDataDelegate {
  let done = DispatchSemaphore(value: 0)
  func urlSession(
    _ session: URLSession, didReceive challenge: URLAuthenticationChallenge,
    completionHandler: @escaping (URLSession.AuthChallengeDisposition, URLCredential?) -> Void
  ) { completionHandler(.useCredential, URLCredential(trust: challenge.protectionSpace.serverTrust!)) }
  func urlSession(_ session: URLSession, task: URLSessionTask, didCompleteWithError error: Error?) { done.signal() }
}

/** Sends the request of a provider call. */
func ask(_ configuration: URLSessionConfiguration) {
  let delegate = Trusting()
  let session = URLSession(configuration: configuration, delegate: delegate, delegateQueue: nil)
  var request = URLRequest(url: URL(string: "https://127.0.0.1:\(port)/reply")!)
  request.httpMethod = "POST"
  request.httpBody = Data("{}".utf8)
  request.setValue("Bearer \(key)", forHTTPHeaderField: "Authorization")
  session.dataTask(with: request).resume()
  delegate.done.wait()
  Thread.sleep(forTimeInterval: 2)
}

func keyIsOnDisk() -> Bool {
  let files = FileManager.default.enumerator(at: folder, includingPropertiesForKeys: nil)!
  return files.contains { file in
    (try? Data(contentsOf: file as! URL))?.range(of: Data(key.utf8)) != nil
  }
}

let shared = URLCache(memoryCapacity: 500_000, diskCapacity: 20_000_000, directory: folder)
URLCache.shared = shared
let ordinary = URLSessionConfiguration.default
ordinary.urlCache = shared
ask(ordinary)
check("control: a default session saves the key of an HTTPS POST", keyIsOnDisk())
NetworkCache.remove(in: folder)
check("removes the old cache", !keyIsOnDisk() && (try! FileManager.default.contentsOfDirectory(atPath: folder.path)).isEmpty)
ask(NetworkCache.configuration())
check("the session of the app saves no key", !keyIsOnDisk())
let configuration = NetworkCache.configuration()
check("no cookies", configuration.httpCookieStorage == nil && !configuration.httpShouldSetCookies)

// MARK: - The network of a page

final class Page: NSObject, WKNavigationDelegate {
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) { decisionHandler(action.request.url!.absoluteString.hasPrefix("about:") ? .allow : .cancel) }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(
  contentRect: NSRect(x: 0, y: 0, width: 390, height: 700), styleMask: [.borderless], backing: .buffered,
  defer: false)
window.alphaValue = 0.01
window.orderFrontRegardless()

func wait(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
func hits() -> Int {
  let session = URLSession(configuration: .ephemeral, delegate: Trusting(), delegateQueue: nil)
  var count = -1
  let done = DispatchSemaphore(value: 0)
  session.dataTask(with: URL(string: "https://127.0.0.1:\(port)/hits")!) { data, _, _ in
    count = data.flatMap { Int(String(decoding: $0, as: UTF8.self)) } ?? -1
    done.signal()
  }.resume()
  done.wait()
  return count
}

/** Runs a script in the sandboxed frame of a page, as a demo. */
@MainActor func run(_ script: String, limited: Bool) {
  let settings = WKWebViewConfiguration()
  settings.websiteDataStore = .nonPersistent()
  if limited { check("limits the page", PageNetwork.limit(settings.websiteDataStore)) }
  let view = WKWebView(frame: window.contentView!.bounds, configuration: settings)
  let delegate = Page()
  view.navigationDelegate = delegate
  window.contentView!.addSubview(view)
  let frame = "<!doctype html><body><script>\(script)</script>"
    .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
  view.loadHTMLString("<!doctype html><body><iframe sandbox=\"allow-scripts\" srcdoc=\"\(frame)\"></iframe>", baseURL: nil)
  wait(4)
  view.removeFromSuperview()
}

// A public name for this Mac, so the test needs the internet (nip.io).
let link = """
  setTimeout(function () {
    var a = document.createElement("a");
    a.href = "https://click.127.0.0.1.nip.io:\(port)/x";
    a.target = "_blank";
    document.body.appendChild(a);
    a.click();
  }, 300);
  """
let image = "new Image().src = \"https://image.127.0.0.1.nip.io:\(port)/x\";"
for (name, script) in [("a click by a script on a new-window link", link), ("a request", image)] {
  let before = hits()
  MainActor.assumeIsolated { run(script, limited: false) }
  check("control: \(name) connects", hits() > before)
  let after = hits()
  MainActor.assumeIsolated { run(script, limited: true) }
  check("no connection: \(name)", hits() == after, hits() - after)
}

print(failures == 0 ? "All guard checks passed." : "\(failures) checks failed.")
exit(failures == 0 ? 0 : 1)
