// Mozel Alerts: the notifier of Mozel's keeper (docs/decisions/0012-agent-keeper.md, section 4; the user's decision of
// 2026-11-21: a notifier of Mozel's own from the start, not osascript). The keeper hands it what to say while Mozel is
// closed; macOS lists it under its own name ("Mozel Alerts") in System Settings › Notifications. Pressed, a
// notification opens Mozel at its conversation: the conversation's id is left in the keeper's folder (open.json, 0600),
// which Mozel reads when it opens or comes to the front, and Mozel is opened by LaunchServices from the bundle this
// notifier is inside of. Nothing else: no network, no other file, no other program.
//
//   Mozel Alerts post --title <t> --subtitle <s> --body <b> --thread <conversation id> --keeper <keeper folder>
//
// Built by scripts/keeper-build.mjs with swiftc (no package), signed by scripts/package.mjs with Mozel's identity.

import AppKit
import UserNotifications

/** The bundle identifier of the app this notifier must be inside of. */
let mozelIdentifier = "com.mimomimoto.mozel"

func argument(_ name: String) -> String? {
  let args = CommandLine.arguments
  guard let at = args.firstIndex(of: name), at + 1 < args.count else { return nil }
  return args[at + 1]
}

/** A conversation's id as Mozel makes them. */
func isThreadId(_ value: String) -> Bool {
  return !value.isEmpty && value.count <= 64 && value.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") }
}

/** The keeper's folder: an absolute path to a folder that is there, the user's own. */
func isKeeperFolder(_ value: String) -> Bool {
  guard value.hasPrefix("/"), !value.contains("\0") else { return false }
  var isDir: ObjCBool = false
  guard FileManager.default.fileExists(atPath: value, isDirectory: &isDir), isDir.boolValue else { return false }
  guard let attributes = try? FileManager.default.attributesOfItem(atPath: value),
    let owner = attributes[.ownerAccountID] as? NSNumber, owner.uint32Value == getuid(),
    let kind = attributes[.type] as? FileAttributeType, kind == .typeDirectory
  else { return false }
  return true
}

/** Mozel.app: the bundle this notifier stands in (Mozel.app/Contents/Helpers/Mozel Alerts.app), if it is Mozel's. */
func mozelApp() -> URL? {
  let url = Bundle.main.bundleURL.deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
  guard url.pathExtension == "app", let bundle = Bundle(url: url), bundle.bundleIdentifier == mozelIdentifier else { return nil }
  return url
}

final class Notifier: NSObject, NSApplicationDelegate, UNUserNotificationCenterDelegate {
  func applicationDidFinishLaunching(_ notification: Notification) {
    let center = UNUserNotificationCenter.current()
    center.delegate = self
    if CommandLine.arguments.count > 1 && CommandLine.arguments[1] == "post" {
      post(center)
    } else {
      // Opened by a press on a notification: the answer comes to the delegate; nothing else is done.
      DispatchQueue.main.asyncAfter(deadline: .now() + 10) { NSApp.terminate(nil) }
    }
  }

  private func post(_ center: UNUserNotificationCenter) {
    guard let body = argument("--body"), let thread = argument("--thread"), isThreadId(thread), let keeper = argument("--keeper"), isKeeperFolder(keeper) else {
      exit(64)
    }
    let content = UNMutableNotificationContent()
    content.title = String((argument("--title") ?? "Mozel").prefix(80))
    content.subtitle = String((argument("--subtitle") ?? "").prefix(80))
    content.body = String(body.prefix(300))
    content.sound = .default
    content.userInfo = ["thread": thread, "keeper": keeper]
    center.requestAuthorization(options: [.alert, .sound]) { granted, _ in
      guard granted else { exit(2) }
      let request = UNNotificationRequest(identifier: UUID().uuidString, content: content, trigger: nil)
      center.add(request) { error in
        DispatchQueue.main.asyncAfter(deadline: .now() + 1) { exit(error == nil ? 0 : 3) }
      }
    }
  }

  // Shown as a banner even if the notifier were in front (it never is: it has no window).
  func userNotificationCenter(_ center: UNUserNotificationCenter, willPresent notification: UNNotification, withCompletionHandler completionHandler: @escaping (UNNotificationPresentationOptions) -> Void) {
    completionHandler([.banner, .sound])
  }

  // Pressed: the conversation is left for Mozel, and Mozel is opened (or brought to the front).
  func userNotificationCenter(_ center: UNUserNotificationCenter, didReceive response: UNNotificationResponse, withCompletionHandler completionHandler: @escaping () -> Void) {
    let info = response.notification.request.content.userInfo
    if let thread = info["thread"] as? String, isThreadId(thread), let keeper = info["keeper"] as? String, isKeeperFolder(keeper) {
      let note: [String: Any] = ["thread": thread, "at": Int(Date().timeIntervalSince1970 * 1000)]
      if let data = try? JSONSerialization.data(withJSONObject: note) {
        let file = URL(fileURLWithPath: keeper).appendingPathComponent("open.json")
        let tmp = URL(fileURLWithPath: keeper).appendingPathComponent("open.json.\(getpid()).tmp")
        if FileManager.default.createFile(atPath: tmp.path, contents: data, attributes: [.posixPermissions: 0o600]) {
          _ = try? FileManager.default.removeItem(at: file)
          _ = try? FileManager.default.moveItem(at: tmp, to: file)
        }
      }
    }
    guard let app = mozelApp() else {
      completionHandler()
      NSApp.terminate(nil)
      return
    }
    NSWorkspace.shared.openApplication(at: app, configuration: NSWorkspace.OpenConfiguration()) { _, _ in
      DispatchQueue.main.async {
        completionHandler()
        NSApp.terminate(nil)
      }
    }
  }
}

let app = NSApplication.shared
let notifier = Notifier()
app.delegate = notifier
app.setActivationPolicy(.accessory)
app.run()
