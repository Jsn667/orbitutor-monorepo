// Limits the network of each page in a lesson to the three CDN hosts (D-018,
// D-031). A click by a script on a link with target="_blank" makes WebKit
// connect to the host of the link, and WebKit asks the app nothing. Thus the
// limit is under the page: the TCP connections to each other host go to a
// proxy that does not exist. On macOS, WebKit then also looks up no name.
//
// This is not a complete block. The proxy has no effect on UDP, so WebRTC
// needs its own lock (src/lib/demo-frame-lock.ts). An address of the phone
// itself does not use the proxy. No Expo here: tests/run-test.sh runs this
// file on macOS.
import Network
import WebKit

enum PageNetwork {
  /** The same list as DEMO_CDN_HOSTS (packages/core/src/demo-sandbox.ts). A test compares them. */
  static let hosts = ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"]

  /** False when this version of the system cannot do it (before iOS 17). */
  @MainActor
  static func limit(_ store: WKWebsiteDataStore, hosts: [String] = hosts) -> Bool {
    guard #available(iOS 17.0, macOS 14.0, *) else { return false }
    var nowhere = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9))
    nowhere.allowFailover = false
    nowhere.excludedDomains = hosts
    store.proxyConfigurations = [nowhere]
    return true
  }
}
