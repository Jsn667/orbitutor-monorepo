// Expo module "AppGuards": it starts the two guards with the app, before any
// request and any page. JS only reads if the pages are limited.
import Expo
import ExpoModulesCore
import ObjectiveC
import WebKit

public final class AppGuardsModule: Module {
  public func definition() -> ModuleDefinition {
    Name("AppGuards")

    Constant("pagesLimited") { AppGuards.pagesLimited }
  }
}

public final class AppGuardsSubscriber: ExpoAppDelegateSubscriber {
  public func application(
    _ application: UIApplication,
    willFinishLaunchingWithOptions launchOptions: [UIApplication.LaunchOptionsKey: Any]? = nil
  ) -> Bool {
    NetworkCache.turnOff()
    ExpoFetchCustomExtension.setCustomURLSessionConfigurationProvider { NetworkCache.configuration() }
    AppGuards.limitPages()
    return true
  }
}

enum AppGuards {
  nonisolated(unsafe) private(set) static var pagesLimited = false

  /**
   * react-native-webview makes the configuration of each WebView in
   * `setUpWkWebViewConfig` and has no option for the network. This adds the
   * limit to its result. When the method is not there, `pagesLimited` stays
   * false, and the app does not run a demo in the hidden page.
   */
  @MainActor
  static func limitPages() {
    let name = NSSelectorFromString("setUpWkWebViewConfig")
    guard !pagesLimited, PageNetwork.limit(.nonPersistent()),
      let type = NSClassFromString("RNCWebViewImpl"), let method = class_getInstanceMethod(type, name)
    else { return }
    typealias Make = @convention(c) (AnyObject, Selector) -> WKWebViewConfiguration
    let make = unsafeBitCast(method_getImplementation(method), to: Make.self)
    let limited: @convention(block) (AnyObject) -> WKWebViewConfiguration = { view in
      let configuration = make(view, name)
      MainActor.assumeIsolated { _ = PageNetwork.limit(configuration.websiteDataStore) }
      return configuration
    }
    method_setImplementation(method, imp_implementationWithBlock(limited))
    pagesLimited = true
  }
}
