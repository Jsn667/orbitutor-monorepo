// Expo module "PageReader": one read of one public web page (PageReader.swift).
// JS gives a host, a path and a time, and gets the page or a failure code. It
// cannot give a header, a port or an address.
import ExpoModulesCore

public final class PageReaderModule: Module {
  private let lock = NSLock()
  private var readers: [String: PageReader] = [:]

  public func definition() -> ModuleDefinition {
    Name("PageReader")

    OnDestroy {
      self.lock.lock()
      let all = Array(self.readers.values)
      self.readers.removeAll()
      self.lock.unlock()
      all.forEach { $0.cancel() }
    }

    AsyncFunction("read") { (id: String, host: String, path: String, seconds: Double, promise: Promise) in
      let reader = PageReader(host: host, path: path, seconds: seconds) { [weak self] result in
        self?.take(id)
        switch result {
        case .success(let page):
          var value: [String: Any] = [
            "status": page.status, "contentType": page.contentType, "text": page.text,
          ]
          value["location"] = page.location
          promise.resolve(value)
        case .failure(let failure):
          promise.resolve(["error": failure.rawValue])
        }
      }
      self.lock.lock()
      self.readers[id] = reader
      self.lock.unlock()
      reader.start()
    }

    Function("cancel") { (id: String) in
      self.take(id)?.cancel()
    }
  }

  @discardableResult
  private func take(_ id: String) -> PageReader? {
    lock.lock()
    defer { lock.unlock() }
    return readers.removeValue(forKey: id)
  }
}
