import CoreLocation
import UIKit
import UserNotifications
import WebKit

// Wellcon Expense for the App Store / TestFlight.
// The screens are the files of the "ios" folder (www in the bundle). This shell adds what a web page cannot do on an
// iPhone: it records the GPS while the phone is locked or another app is open, and shows the 9:00 reminder.

@main
final class AppDelegate: UIResponder, UIApplicationDelegate, UNUserNotificationCenterDelegate {
    /// What a tapped notification should open; the page asks for it ("opened")
    static var open = ""

    func application(_ app: UIApplication, didFinishLaunchingWithOptions options: [UIApplication.LaunchOptionsKey: Any]? = nil) -> Bool {
        UNUserNotificationCenter.current().delegate = self
        Tracker.shared.restore()          // also when iOS starts the app again in the background during a trip
        return true
    }

    func application(_ app: UIApplication, configurationForConnecting session: UISceneSession,
                     options: UIScene.ConnectionOptions) -> UISceneConfiguration {
        let c = UISceneConfiguration(name: "Default", sessionRole: session.role)
        c.delegateClass = SceneDelegate.self
        return c
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification,
                                withCompletionHandler done: @escaping (UNNotificationPresentationOptions) -> Void) {
        done([.banner, .sound])
    }

    func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse,
                                withCompletionHandler done: @escaping () -> Void) {
        AppDelegate.open = response.notification.request.content.userInfo["open"] as? String ?? ""
        done()
    }
}

final class SceneDelegate: UIResponder, UIWindowSceneDelegate {
    var window: UIWindow?

    func scene(_ scene: UIScene, willConnectTo session: UISceneSession, options: UIScene.ConnectionOptions) {
        guard let scene = scene as? UIWindowScene else { return }
        let w = UIWindow(windowScene: scene)
        w.overrideUserInterfaceStyle = .light
        w.rootViewController = WebController()
        w.makeKeyAndVisible()
        window = w
    }

    func sceneDidBecomeActive(_ scene: UIScene) { Tracker.shared.active = true }
    func sceneWillResignActive(_ scene: UIScene) { Tracker.shared.active = false }
}

// MARK: - GPS

/// Records fixes to a file, so nothing is lost when iOS closes the app. The page reads them ("pull") and counts the km.
/// One line per fix: seq,lat,lng,accuracy,time
final class Tracker: NSObject, CLLocationManagerDelegate {
    static let shared = Tracker()

    private let manager = CLLocationManager()
    private let prefs = UserDefaults.standard
    private let file = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0].appendingPathComponent("fixes.csv")
    private var fixes: [[Double]] = []
    private(set) var on = false
    var active = false          // the app is on the screen

    // For the automatic end, same rule as TripStore.kt / trip.js
    private var origin: CLLocation?
    private var left = false

    private override init() {
        super.init()
        manager.delegate = self
        manager.desiredAccuracy = kCLLocationAccuracyBest
        manager.distanceFilter = kCLDistanceFilterNone
        manager.activityType = .otherNavigation
        manager.pausesLocationUpdatesAutomatically = false
        try? FileManager.default.createDirectory(at: file.deletingLastPathComponent(), withIntermediateDirectories: true)
    }

    var denied: Bool { [.denied, .restricted].contains(manager.authorizationStatus) }
    var rough: Bool { !denied && manager.authorizationStatus != .notDetermined && manager.accuracyAuthorization == .reducedAccuracy }

    /// A trip was running when the app was closed
    func restore() {
        guard prefs.bool(forKey: "trip") else { return }
        load()
        run()
    }

    func start() {
        fixes = []
        origin = nil
        left = false
        prefs.set(0, forKey: "seq")
        try? FileManager.default.removeItem(at: file)
        prefs.set(true, forKey: "trip")
        run()
    }

    func resume() {
        if on { return }
        if fixes.isEmpty { load() }
        // The page says the trip goes on, so the last fix must not end it at once again
        left = false
        prefs.set(true, forKey: "trip")
        run()
    }

    func stop() {
        pause()
        prefs.set(false, forKey: "trip")
        fixes = []
        try? FileManager.default.removeItem(at: file)
    }

    /// The fixes after `seq`; the older ones have been counted by the page and are forgotten
    func pull(after seq: Double) -> [String: Any] {
        let before = fixes.count
        fixes.removeAll { $0[0] <= seq }
        if before - fixes.count > 0 && (fixes.isEmpty || before > 200) { save() }
        let part = Array(fixes.prefix(3000))
        return ["fixes": part, "more": part.count < fixes.count, "on": on, "denied": denied, "rough": rough]
    }

    private func run() {
        on = true
        switch manager.authorizationStatus {
        case .notDetermined: manager.requestWhenInUseAuthorization()       // goes on in locationManagerDidChangeAuthorization
        case .authorizedWhenInUse, .authorizedAlways: begin()
        default: break
        }
    }

    private func begin() {
        manager.allowsBackgroundLocationUpdates = true
        manager.showsBackgroundLocationIndicator = true
        manager.startUpdatingLocation()
        if manager.authorizationStatus == .authorizedAlways {
            manager.startMonitoringSignificantLocationChanges()            // lets iOS start the app again if it closed it
        }
    }

    private func pause() {
        on = false
        manager.stopUpdatingLocation()
        manager.stopMonitoringSignificantLocationChanges()
        manager.allowsBackgroundLocationUpdates = false
    }

    func locationManagerDidChangeAuthorization(_ m: CLLocationManager) {
        guard on else { return }
        if m.authorizationStatus == .authorizedWhenInUse {
            begin()
            if !prefs.bool(forKey: "askedAlways") {
                prefs.set(true, forKey: "askedAlways")
                m.requestAlwaysAuthorization()
            }
        } else if m.authorizationStatus == .authorizedAlways {
            begin()
        }
    }

    func locationManager(_ m: CLLocationManager, didFailWithError error: Error) {}      // iOS keeps trying

    func locationManager(_ m: CLLocationManager, didUpdateLocations list: [CLLocation]) {
        guard on else { return }
        for l in list {
            // Same filter as Android: accurate to 50 m, fresh, one fix every 3 seconds
            guard l.horizontalAccuracy >= 0, l.horizontalAccuracy <= 50, abs(l.timestamp.timeIntervalSinceNow) < 15 else { continue }
            let t = (l.timestamp.timeIntervalSince1970 * 1000).rounded()
            if t - prefs.double(forKey: "lastFix") < 3000 && prefs.integer(forKey: "seq") > 0 { continue }
            let seq = prefs.integer(forKey: "seq") + 1
            prefs.set(seq, forKey: "seq")
            prefs.set(t, forKey: "lastFix")
            let fix = [Double(seq), round6(l.coordinate.latitude), round6(l.coordinate.longitude), l.horizontalAccuracy.rounded(), t]
            fixes.append(fix)
            append(fix)
            if home(l, t) { return }
        }
    }

    /// Back within 100 m of the start after at least one hour: stop recording and tell the person
    private func home(_ l: CLLocation, _ t: Double) -> Bool {
        guard let o = origin else {
            origin = l
            if prefs.integer(forKey: "seq") == 1 {
                prefs.set([l.coordinate.latitude, l.coordinate.longitude, t], forKey: "origin")
            } else if let p = prefs.array(forKey: "origin") as? [Double], p.count == 3 {
                origin = CLLocation(latitude: p[0], longitude: p[1])
            }
            return false
        }
        let d = l.distance(from: o)
        if d > 100 { left = true }
        guard left, d <= 100, let p = prefs.array(forKey: "origin") as? [Double], p.count == 3, t - p[2] >= 3_600_000 else { return false }
        pause()
        prefs.set(false, forKey: "trip")
        if !active {
            Reminders.show("Trip ended automatically", "You are back at the starting point. Open the app to save and upload the trip.")
        }
        return true
    }

    private func round6(_ x: Double) -> Double { (x * 1_000_000).rounded() / 1_000_000 }

    private func line(_ f: [Double]) -> String { "\(Int(f[0])),\(f[1]),\(f[2]),\(Int(f[3])),\(Int(f[4]))\n" }

    /// Readable while the phone is locked (after it was unlocked once since it was switched on)
    private func save() {
        try? Data(fixes.map(line).joined().utf8).write(to: file, options: [.atomic, .completeFileProtectionUntilFirstUserAuthentication])
    }

    private func append(_ f: [Double]) {
        guard let h = try? FileHandle(forWritingTo: file) else { save(); return }
        defer { try? h.close() }
        _ = try? h.seekToEnd()
        try? h.write(contentsOf: Data(line(f).utf8))
    }

    private func load() {
        guard let text = try? String(contentsOf: file, encoding: .utf8) else { return }
        fixes = text.split(separator: "\n").map { $0.split(separator: ",").compactMap { Double($0) } }.filter { $0.count == 5 }
    }
}

// MARK: - Notifications of the phone itself

enum Reminders {
    static func show(_ title: String, _ body: String) {
        UNUserNotificationCenter.current().add(UNNotificationRequest(identifier: UUID().uuidString, content: content(title, body, ""), trigger: nil))
    }

    /// Replaces all planned 9:00 reminders
    static func plan(_ list: [[String: Any]]) {
        let center = UNUserNotificationCenter.current()
        center.removeAllPendingNotificationRequests()
        if list.isEmpty { return }
        center.requestAuthorization(options: [.alert, .sound]) { ok, _ in
            guard ok else { return }
            for x in list {
                guard let at = x["at"] as? Double, let title = x["title"] as? String, let body = x["body"] as? String else { continue }
                let when = Calendar.current.dateComponents([.year, .month, .day, .hour, .minute], from: Date(timeIntervalSince1970: at / 1000))
                center.add(UNNotificationRequest(identifier: "day-\(Int(at))", content: content(title, body, "status"),
                                                 trigger: UNCalendarNotificationTrigger(dateMatching: when, repeats: false)))
            }
        }
    }

    private static func content(_ title: String, _ body: String, _ open: String) -> UNMutableNotificationContent {
        let c = UNMutableNotificationContent()
        c.title = title
        c.body = body
        c.sound = .default
        c.userInfo = ["open": open]
        return c
    }
}

// MARK: - Screen

final class WebController: UIViewController, WKScriptMessageHandlerWithReply, WKUIDelegate, WKNavigationDelegate {
    private var web: WKWebView!

    override var preferredStatusBarStyle: UIStatusBarStyle { .darkContent }

    override func viewDidLoad() {
        super.viewDidLoad()
        view.backgroundColor = .white
        let c = WKWebViewConfiguration()
        c.applicationNameForUserAgent = "WellconExpense/1.0"        // the map server wants to know who asks
        c.setURLSchemeHandler(Files(), forURLScheme: "wellcon")
        c.userContentController.addScriptMessageHandler(self, contentWorld: .page, name: "wellcon")
        web = WKWebView(frame: view.bounds, configuration: c)
        web.autoresizingMask = [.flexibleWidth, .flexibleHeight]
        web.scrollView.contentInsetAdjustmentBehavior = .never
        web.scrollView.bounces = false
        web.uiDelegate = self
        web.navigationDelegate = self
        view.addSubview(web)
        web.load(URLRequest(url: URL(string: "wellcon://app/index.html")!))
    }

    /// Calls from app.js: native('pull', {after: 12}) and so on
    func userContentController(_ controller: WKUserContentController, didReceive message: WKScriptMessage,
                               replyHandler: @escaping (Any?, String?) -> Void) {
        guard message.frameInfo.securityOrigin.protocol == "wellcon", let m = message.body as? [String: Any], let cmd = m["cmd"] as? String else {
            replyHandler(nil, "Bad call")
            return
        }
        var reply: Any = true
        switch cmd {
        case "start": Tracker.shared.start()
        case "resume": Tracker.shared.resume()
        case "stop": Tracker.shared.stop()
        case "pull": reply = Tracker.shared.pull(after: m["after"] as? Double ?? 0)
        case "remind": Reminders.plan(m["list"] as? [[String: Any]] ?? [])
        case "opened":
            reply = AppDelegate.open
            AppDelegate.open = ""
        case "settings":
            if let u = URL(string: UIApplication.openSettingsURLString) { UIApplication.shared.open(u) }
        default:
            replyHandler(nil, "Unknown call")
            return
        }
        replyHandler(reply, nil)
    }

    /// Links (Google Maps, bill photos, Google Sheet) open outside; only our own pages run in here
    func webView(_ webView: WKWebView, createWebViewWith configuration: WKWebViewConfiguration, for action: WKNavigationAction,
                 windowFeatures: WKWindowFeatures) -> WKWebView? {
        if let u = action.request.url, u.scheme == "https" { UIApplication.shared.open(u) }
        return nil
    }

    func webView(_ webView: WKWebView, decidePolicyFor action: WKNavigationAction, decisionHandler: @escaping (WKNavigationActionPolicy) -> Void) {
        let scheme = action.request.url?.scheme ?? ""
        if action.targetFrame != nil && scheme != "wellcon" && scheme != "about" {
            if scheme == "https", let u = action.request.url { UIApplication.shared.open(u) }
            decisionHandler(.cancel)
        } else {
            decisionHandler(.allow)
        }
    }

    /// iOS closed the page to save memory: open it again (the trip is saved)
    func webViewWebContentProcessDidTerminate(_ webView: WKWebView) { webView.reload() }
}

/// Serves the www folder of the app as wellcon://app/...
final class Files: NSObject, WKURLSchemeHandler {
    private let types = ["html": "text/html", "js": "text/javascript", "css": "text/css", "png": "image/png",
                         "webmanifest": "application/manifest+json", "txt": "text/plain"]

    func webView(_ webView: WKWebView, start task: WKURLSchemeTask) {
        let url = task.request.url!
        var name = url.lastPathComponent
        if name.isEmpty || name == "/" { name = "index.html" }
        guard let root = Bundle.main.resourceURL?.appendingPathComponent("www"), let data = try? Data(contentsOf: root.appendingPathComponent(name)) else {
            task.didFailWithError(URLError(.fileDoesNotExist))
            return
        }
        let type = types[(name as NSString).pathExtension] ?? "application/octet-stream"
        let head = ["Content-Type": type + (type.hasPrefix("text") ? "; charset=utf-8" : ""), "Content-Length": String(data.count), "Cache-Control": "no-store"]
        task.didReceive(HTTPURLResponse(url: url, statusCode: 200, httpVersion: "HTTP/1.1", headerFields: head)!)
        task.didReceive(data)
        task.didFinish()
    }

    func webView(_ webView: WKWebView, stop task: WKURLSchemeTask) {}
}
