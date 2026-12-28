// Keeps the requests of the app out of the URL cache (D-028). The system saves
// a cached request with its headers, so the learner's API key was in clear text
// in Library/Caches, also for HTTPS and POST. No Expo here: tests/run-test.sh
// runs this file on macOS.
import Foundation

enum NetworkCache {
  /** The files of the system's URL cache. */
  private static let files = ["Cache.db", "Cache.db-shm", "Cache.db-wal", "fsCachedData"]

  /** The session of `expo/fetch`: no cache and no cookies. */
  static func configuration() -> URLSessionConfiguration {
    let configuration = URLSessionConfiguration.ephemeral
    configuration.urlCache = nil
    configuration.requestCachePolicy = .reloadIgnoringLocalCacheData
    configuration.httpCookieStorage = nil
    configuration.httpShouldSetCookies = false
    configuration.httpCookieAcceptPolicy = .never
    return configuration
  }

  /**
   * Turns the shared cache off, and then deletes the cache that an older version
   * of the app wrote. False when a file of it stays: the next start tries again.
   */
  static func turnOff(in folder: URL) -> Bool {
    URLCache.shared = URLCache(memoryCapacity: 0, diskCapacity: 0)
    let paths = files.map { folder.appendingPathComponent($0) }
    for path in paths { try? FileManager.default.removeItem(at: path) }
    return paths.allSatisfy { !FileManager.default.fileExists(atPath: $0.path) }
  }

  /** Before the first request of the app: no other session can use a cache on the disk. */
  static func turnOff() {
    guard let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask).first,
      let app = Bundle.main.bundleIdentifier
    else { return }
    if !turnOff(in: caches.appendingPathComponent(app)) { NSLog("AppGuards: an old network cache stays") }
  }
}
