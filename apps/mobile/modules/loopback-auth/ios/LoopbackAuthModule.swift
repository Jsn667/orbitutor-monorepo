// Expo module "LoopbackAuth": the return address of a sign-in on 127.0.0.1
// (LoopbackServer.swift) and the signature check (RS256.swift). Both are
// tested on macOS without Expo.
//
// Event: loopbackAuthCallback {url}: the full return address with the code.
import ExpoModulesCore
import UIKit

internal final class LoopbackStartException: Exception, @unchecked Sendable {
  override var reason: String { "The return address could not start." }
}

public final class LoopbackAuthModule: Module {
  private let lock = NSLock()
  private var server: LoopbackServer?
  private var background = UIBackgroundTaskIdentifier.invalid

  public func definition() -> ModuleDefinition {
    Name("LoopbackAuth")

    Events("loopbackAuthCallback")

    OnDestroy { self.replace(with: nil) }

    // Safari covers the app: ask iOS for some time to catch the answer.
    OnAppEntersBackground {
      guard self.current() != nil else { return }
      self.background = UIApplication.shared.beginBackgroundTask { self.endBackground() }
    }

    OnAppEntersForeground {
      self.endBackground()
      self.current()?.restart()
    }

    AsyncFunction("start") { (state: String, returnURL: String, promise: Promise) in
      let server = LoopbackServer(state: state, returnURL: returnURL) { [weak self] url in
        self?.sendEvent("loopbackAuthCallback", ["url": url])
      }
      self.replace(with: server)
      server.start { port in
        if let port { promise.resolve(Int(port)) } else { promise.reject(LoopbackStartException()) }
      }
    }

    Function("stop") { self.replace(with: nil) }

    Function("verifyRS256") { (signed: String, signature: String, modulus: String, exponent: String) -> Bool in
      guard let signature = Data(base64Encoded: signature),
        let modulus = Data(base64Encoded: modulus),
        let exponent = Data(base64Encoded: exponent)
      else { return false }
      return RS256.verify(Data(signed.utf8), signature: signature, modulus: modulus, exponent: exponent)
    }
  }

  private func current() -> LoopbackServer? {
    lock.lock()
    defer { lock.unlock() }
    return server
  }

  private func replace(with next: LoopbackServer?) {
    lock.lock()
    let old = server
    server = next
    lock.unlock()
    old?.stop()
  }

  private func endBackground() {
    guard background != .invalid else { return }
    UIApplication.shared.endBackgroundTask(background)
    background = .invalid
  }
}
