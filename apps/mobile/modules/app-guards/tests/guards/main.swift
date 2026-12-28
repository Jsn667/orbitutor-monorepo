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
let pages = URL(fileURLWithPath: CommandLine.arguments[3])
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
check("removes the old cache", NetworkCache.turnOff(in: folder) && !keyIsOnDisk())
check("nothing of it stays", try! FileManager.default.contentsOfDirectory(atPath: folder.path).isEmpty)
ask(.default)
check("the shared cache saves nothing more", !keyIsOnDisk())
let locked = folder.appendingPathComponent("locked")
try! FileManager.default.createDirectory(at: locked, withIntermediateDirectories: false)
try! Data(key.utf8).write(to: locked.appendingPathComponent("Cache.db"))
try! FileManager.default.setAttributes([.posixPermissions: 0o500], ofItemAtPath: locked.path)
check("says that a file stays", !NetworkCache.turnOff(in: locked))
try! FileManager.default.setAttributes([.posixPermissions: 0o700], ofItemAtPath: locked.path)
check("removes it at the next start", NetworkCache.turnOff(in: locked))
ask(NetworkCache.configuration())
check("the session of the app saves no key", !keyIsOnDisk())
let configuration = NetworkCache.configuration()
check("no cookies", configuration.httpCookieStorage == nil && !configuration.httpShouldSetCookies)

// MARK: - The network of a page

/** The rule of web-island.tsx: the page loads, and then the one frame of the demo. */
final class Page: NSObject, WKNavigationDelegate {
  let frames: Int
  var loaded = 0
  init(frames: Int) { self.frames = frames }
  func webView(
    _ view: WKWebView, decidePolicyFor action: WKNavigationAction,
    decisionHandler: @escaping (WKNavigationActionPolicy) -> Void
  ) {
    guard action.request.url!.absoluteString.hasPrefix("about:"), let target = action.targetFrame else {
      return decisionHandler(.cancel)
    }
    if !target.isMainFrame { loaded += 1 }
    decisionHandler(target.isMainFrame || loaded <= frames ? .allow : .cancel)
  }
}

let app = NSApplication.shared
app.setActivationPolicy(.accessory)
let window = NSWindow(
  contentRect: NSRect(x: 0, y: 0, width: 390, height: 700), styleMask: [.borderless], backing: .buffered,
  defer: false)
window.alphaValue = 0.01
window.orderFrontRegardless()

func wait(_ seconds: Double) { RunLoop.main.run(until: Date().addingTimeInterval(seconds)) }
/** What the counters saw. */
func hits(_ name: String = "named") -> Int {
  let session = URLSession(configuration: .ephemeral, delegate: Trusting(), delegateQueue: nil)
  var counts: [String: Int]?
  let done = DispatchSemaphore(value: 0)
  session.dataTask(with: URL(string: "https://127.0.0.1:\(port)/hits")!) { data, _, _ in
    counts = data.flatMap { try? JSONDecoder().decode([String: Int].self, from: $0) }
    done.signal()
  }.resume()
  done.wait()
  guard let counts else { fatalError("the counter does not answer") }
  return counts[name] ?? 0
}

/** The guards of a page. The app uses all of them. */
struct Guards: OptionSet {
  let rawValue: Int
  static let network = Guards(rawValue: 1)
  static let lock = Guards(rawValue: 2)
  static let oneFrame = Guards(rawValue: 4)
}
let lock = try! String(contentsOf: pages.appendingPathComponent("lock.js"), encoding: .utf8)

@MainActor func show(_ html: String, _ guards: Guards, hosts: [String] = PageNetwork.hosts, for time: Double = 3) {
  let settings = WKWebViewConfiguration()
  settings.websiteDataStore = .nonPersistent()
  settings.mediaTypesRequiringUserActionForPlayback = []
  if guards.contains(.network), !PageNetwork.limit(settings.websiteDataStore, hosts: hosts) {
    check("limits the page", false)
  }
  if guards.contains(.lock) {
    settings.userContentController.addUserScript(
      WKUserScript(source: lock, injectionTime: .atDocumentStart, forMainFrameOnly: false))
  }
  let view = WKWebView(frame: window.contentView!.bounds, configuration: settings)
  let delegate = Page(frames: guards.contains(.oneFrame) ? 1 : 99)
  view.navigationDelegate = delegate
  window.contentView!.addSubview(view)
  view.loadHTMLString(html, baseURL: nil)
  wait(time)
  view.navigationDelegate = nil
  view.removeFromSuperview()
}
/** Runs a script in the sandboxed frame of a page, as a demo. */
@MainActor func run(_ script: String, limited: Bool) {
  let frame = "<!doctype html><body><script>\(script)</script>"
    .replacingOccurrences(of: "&", with: "&amp;").replacingOccurrences(of: "\"", with: "&quot;")
  show(
    "<!doctype html><body><iframe sandbox=\"allow-scripts\" srcdoc=\"\(frame)\"></iframe>",
    limited ? .network : [], for: 4)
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

// MARK: - Each way out of a demo

/** The ways that must reach a counter with no guard. WebKit itself stops the others. */
let ways: Set = [
  "the demo itself", "a srcdoc frame", "a frame in a shadow root", "a srcdoc frame made by a script",
  "a demo that opens about:srcdoc in its own frame", "a video list", "a name in a video list",
  "an early connection",
]
/** Each layer alone, and then the app. The control is page 0 of each demo. */
let layers: [(String, Guards)] = [
  ("the lock", [.network, .lock]), ("one frame", [.network, .oneFrame]),
  ("the app", [.network, .lock, .oneFrame]),
]
/** GUARDS_REPEAT=<n> does each check more often, to find a race. */
let times = Int(ProcessInfo.processInfo.environment["GUARDS_REPEAT"] ?? "") ?? 1
let demos = try! String(contentsOf: pages.appendingPathComponent("names"), encoding: .utf8).split(separator: "\n")
MainActor.assumeIsolated {
  /** Shows the page with this number, which has its own counter. */
  @MainActor func reaches(_ number: Int, _ guards: Guards) -> Bool {
    show(try! String(contentsOf: pages.appendingPathComponent("\(number).html"), encoding: .utf8), guards)
    return hits(String(number)) > 0
  }
  var guarded: [(Int, String)] = []
  for (index, way) in demos.map(String.init).enumerated() {
    let first = index * (layers.count + 1)
    if ways.contains(way) { check("control: \(way) gets out", reaches(first, [])) }
    for (offset, (layer, guards)) in layers.enumerated() {
      let number = first + offset + 1
      guarded.append((number, "\(layer), \(way)"))
      for _ in 0..<max(times, 1) { check("\(layer) stops \(way)", !reaches(number, guards)) }
    }
  }
  wait(5)
  let late = guarded.filter { hits(String($0.0)) > 0 }.map(\.1)
  check("no guarded page gets out later", late.isEmpty, late)

  // A host of the list ends the name of another host ("evil" + "unpkg.com").
  for (host, passes) in [("guard-cdn.local", true), ("evilguard-cdn.local", false)] {
    let before = hits(host == "guard-cdn.local" ? "guard-cdn" : "evilguard-cdn")
    show("<!doctype html><img src=\"https://\(host)/x.png\">", .network, hosts: ["guard-cdn.local"])
    let after = hits(host == "guard-cdn.local" ? "guard-cdn" : "evilguard-cdn")
    check(passes ? "control: a host of the list passes" : "a name that only ends like a host of the list does not pass", (after > before) == passes)
  }
}

print(failures == 0 ? "All guard checks passed." : "\(failures) checks failed.")
exit(failures == 0 ? 0 : 1)
