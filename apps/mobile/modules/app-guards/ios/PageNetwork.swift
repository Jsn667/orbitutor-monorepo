// Limits the network of each page in a lesson to the three CDN hosts (D-018,
// D-031). A click by a script on a link with target="_blank" makes WebKit
// connect to the host of the link, and WebKit asks the app nothing. Thus the
// limit is under the page: each other host goes to a proxy that does not
// exist, so no name lookup and no connection leaves the phone. An address of the phone
// itself does not use the proxy. No Expo here: tests/run-test.sh runs this
// file on macOS.
import Network
import WebKit

enum PageNetwork {
  /** The same list as ARTIFACT_CDN_HOSTS (src/lib/artifacts.ts). A test compares them. */
  static let hosts = ["cdn.jsdelivr.net", "unpkg.com", "cdnjs.cloudflare.com"]

  /** False when this version of the system cannot do it (before iOS 17). */
  @MainActor
  static func limit(_ store: WKWebsiteDataStore) -> Bool {
    guard #available(iOS 17.0, macOS 14.0, *) else { return false }
    var nowhere = ProxyConfiguration(httpCONNECTProxy: .hostPort(host: "127.0.0.1", port: 9))
    nowhere.allowFailover = false
    nowhere.excludedDomains = hosts
    store.proxyConfigurations = [nowhere]
    return true
  }
}
