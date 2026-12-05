// mozel-eventkit: Mozel's helper for the Mac's Reminders and Calendar (docs/decisions/0013-eventkit-helper.md, the user's
// decision of 2026-11-22). Mozel's main process starts it by its absolute path (Contents/Helpers/mozel-eventkit), so
// that macOS holds Mozel responsible for it: the question for Reminders or Calendars is asked in Mozel's name, with the
// words of Mozel's Info.plist, and System Settings › Privacy & Security lists Mozel. One request a run: one JSON line on
// standard input, one JSON line on standard output, then it ends.
//
//   {"v":1,"op":"status"}                                    where macOS stands on both services; asks nothing
//   {"v":1,"op":"request","service":"reminders"}             macOS's own question (only after the user's press in Mozel)
//   {"v":1,"op":"lists"}                                     the reminder lists and calendars it may read
//   {"v":1,"op":"events","from":ISO,"to":ISO,"calendars":[ids]|null}
//   {"v":1,"op":"reminders","lists":[ids]|null,"completedSince":ISO|null}
//   {"v":1,"op":"complete","id":id,"done":true}              a reminder completed (or not completed again)
//   {"v":1,"op":"add","title":t,"due":"YYYY-MM-DD"|null,"list":id|null}
//   {"v":1,"op":"update","id":id,"title":t?,"due":"YYYY-MM-DD"|null?}   renamed, or another day (a field left out stays)
//
// Since 2026-11-22 the lists and calendars carry their colour ("#rrggbb"), the reminder lists which one is the default,
// and an event its location and its address (https only).
//
// Answers are {"v":1,"ok":true,…} or {"v":1,"ok":false,"error":{"code":…,"message":…}}. Nothing but EventKit is
// touched: no network, no file, no other program. A read never asks: without access it answers the status as its
// error. Built by scripts/eventkit-build.mjs with swiftc (no package), signed by scripts/package.mjs with Mozel's
// identity and the hardened runtime.

import CoreGraphics
import EventKit
import Foundation

let maxRequestBytes = 64 * 1024
let maxItems = 500
let maxTitle = 300
let maxLocation = 200
let maxUrl = 2048

func write(_ object: [String: Any]) -> Never {
  var answer = object
  answer["v"] = 1
  guard let data = try? JSONSerialization.data(withJSONObject: answer, options: []), var line = String(data: data, encoding: .utf8) else {
    FileHandle.standardOutput.write("{\"v\":1,\"ok\":false,\"error\":{\"code\":\"failed\",\"message\":\"The answer could not be written\"}}\n".data(using: .utf8)!)
    exit(1)
  }
  line += "\n"
  FileHandle.standardOutput.write(line.data(using: .utf8)!)
  exit(0)
}

func fail(_ code: String, _ message: String) -> Never {
  write(["ok": false, "error": ["code": code, "message": message]])
}

func ok(_ fields: [String: Any]) -> Never {
  var all = fields
  all["ok"] = true
  write(all)
}

// ----- the request ---------------------------------------------------------------------------------------------------

guard let line = readLine(strippingNewline: true), line.utf8.count <= maxRequestBytes else { fail("bad-request", "One request of at most 64 KB") }
guard let data = line.data(using: .utf8), let parsed = try? JSONSerialization.jsonObject(with: data), let request = parsed as? [String: Any] else { fail("bad-request", "Not a JSON object") }
guard (request["v"] as? Int) == 1, let op = request["op"] as? String else { fail("bad-request", "Not a request of version 1") }

/** An id as EventKit makes them: printable, no spaces, 255 characters at most. */
func isId(_ value: String) -> Bool {
  return !value.isEmpty && value.count <= 255 && value.unicodeScalars.allSatisfy { $0.isASCII && $0.value > 32 && $0.value < 127 && $0 != "|" && $0 != "\"" && $0 != "\\" }
}
func ids(_ key: String) -> [String]? {
  guard let raw = request[key], !(raw is NSNull) else { return nil }
  guard let list = raw as? [String], list.count <= 40, list.allSatisfy(isId) else { fail("bad-request", "\(key): at most 40 ids") }
  return list
}

let isoOut: ISO8601DateFormatter = {
  let formatter = ISO8601DateFormatter()
  formatter.formatOptions = [.withInternetDateTime]
  return formatter
}()
func date(_ key: String) -> Date? {
  guard let text = request[key] as? String, text.count <= 40 else { return nil }
  let fractional = ISO8601DateFormatter()
  fractional.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
  return fractional.date(from: text) ?? isoOut.date(from: text)
}

// ----- where macOS stands --------------------------------------------------------------------------------------------

/** EKAuthorizationStatus by its value (3 is full access, and "authorized" before macOS 14; 4 is write only). */
func statusWord(_ type: EKEntityType) -> String {
  switch EKEventStore.authorizationStatus(for: type).rawValue {
  case 0: return "not-determined"
  case 1: return "restricted"
  case 2: return "denied"
  case 3: return "full"
  case 4: return "write-only"
  default: return "denied"
  }
}

/** A read or a change needs full access; without it the answer is where macOS stands, and nothing is asked. */
func requireFull(_ type: EKEntityType) {
  let status = statusWord(type)
  if status != "full" { fail(status, type == .reminder ? "Reminders are not allowed" : "Calendars are not allowed") }
}

/** Waits for EventKit's completion (it calls back on a queue of its own). */
func wait(seconds: Double, _ start: (@escaping () -> Void) -> Void) -> Bool {
  let done = DispatchSemaphore(value: 0)
  start { done.signal() }
  return done.wait(timeout: .now() + seconds) == .success
}

func clean(_ text: String?) -> String {
  let words = (text ?? "").components(separatedBy: .controlCharacters).joined(separator: " ").trimmingCharacters(in: .whitespacesAndNewlines)
  return String(words.prefix(maxTitle))
}

/** A calendar's colour in sRGB as "#rrggbb" (nil when it has none that converts). */
func hex(_ color: CGColor?) -> String? {
  guard let color = color, let srgb = CGColorSpace(name: CGColorSpace.sRGB), let converted = color.converted(to: srgb, intent: .defaultIntent, options: nil), let parts = converted.components, parts.count >= 3 else { return nil }
  let byte = { (value: CGFloat) -> Int in Int((min(max(value, 0), 1) * 255).rounded()) }
  return String(format: "#%02x%02x%02x", byte(parts[0]), byte(parts[1]), byte(parts[2]))
}

func lists(_ store: EKEventStore, _ type: EKEntityType) -> [[String: Any]] {
  let preferred = type == .reminder ? store.defaultCalendarForNewReminders()?.calendarIdentifier : nil
  return store.calendars(for: type).prefix(100).map { calendar in
    var one: [String: Any] = ["id": calendar.calendarIdentifier, "title": clean(calendar.title)]
    if let account = calendar.source?.title, !account.isEmpty { one["account"] = String(account.prefix(80)) }
    if let color = hex(calendar.cgColor) { one["color"] = color }
    if preferred != nil && calendar.calendarIdentifier == preferred { one["default"] = true }
    return one
  }
}

/** A day of a reminder's due date as Mozel writes it: "2026-11-22", or a moment when it has a time of day. */
let dayFormat: DateFormatter = {
  let day = DateFormatter()
  day.calendar = Calendar(identifier: .gregorian)
  day.locale = Locale(identifier: "en_US_POSIX")
  day.dateFormat = "yyyy-MM-dd"
  return day
}()
func dueWords(_ reminder: EKReminder) -> Any {
  guard let parts = reminder.dueDateComponents, let due = Calendar.current.date(from: parts) else { return NSNull() }
  // A day with no time stays a day; a time of day is a moment.
  return parts.hour == nil ? dayFormat.string(from: due) : isoOut.string(from: due)
}

func chosenCalendars(_ store: EKEventStore, _ type: EKEntityType, _ chosen: [String]?) -> [EKCalendar]? {
  guard let chosen = chosen else { return nil }
  let found = store.calendars(for: type).filter { chosen.contains($0.calendarIdentifier) }
  // None of those is there any more: nothing, rather than everything.
  return found
}

// ----- the operations ------------------------------------------------------------------------------------------------

switch op {
case "status":
  ok(["reminders": statusWord(.reminder), "calendars": statusWord(.event)])

case "request":
  guard let service = request["service"] as? String, service == "reminders" || service == "calendars" else { fail("bad-request", "service: reminders or calendars") }
  let type: EKEntityType = service == "reminders" ? .reminder : .event
  let store = EKEventStore()
  let answered = wait(seconds: 170) { finished in
    if #available(macOS 14.0, *) {
      if type == .reminder { store.requestFullAccessToReminders { _, _ in finished() } }
      else { store.requestFullAccessToEvents { _, _ in finished() } }
    } else {
      store.requestAccess(to: type) { _, _ in finished() }
    }
  }
  if !answered { fail("failed", "macOS did not answer in time") }
  ok(["service": service, "status": statusWord(type)])

case "lists":
  let store = EKEventStore()
  ok(["lists": statusWord(.reminder) == "full" ? lists(store, .reminder) : [], "calendars": statusWord(.event) == "full" ? lists(store, .event) : []])

case "events":
  requireFull(.event)
  guard let from = date("from"), let to = date("to"), from < to, to.timeIntervalSince(from) <= 31 * 86_400 else { fail("bad-request", "from and to: two moments, at most 31 days apart") }
  let store = EKEventStore()
  let calendars = chosenCalendars(store, .event, ids("calendars"))
  var events: [[String: Any]] = []
  if calendars == nil || !(calendars!.isEmpty) {
    let found = store.events(matching: store.predicateForEvents(withStart: from, end: to, calendars: calendars)).sorted { $0.startDate < $1.startDate }
    for event in found.prefix(maxItems) {
      guard let id = event.eventIdentifier ?? event.calendarItemIdentifier as String?, isId(id), let start = event.startDate, let end = event.endDate else { continue }
      var one: [String: Any] = ["id": id, "title": clean(event.title), "calendar": event.calendar.calendarIdentifier, "start": isoOut.string(from: start), "end": isoOut.string(from: end), "allDay": event.isAllDay]
      let place = String(clean(event.location).prefix(maxLocation))
      if !place.isEmpty { one["location"] = place }
      // Only an https address is handed over (Mozel checks it again): a meeting's link, opened as a tab.
      if let url = event.url, url.scheme?.lowercased() == "https", url.user == nil, url.password == nil, url.absoluteString.count <= maxUrl { one["url"] = url.absoluteString }
      events.append(one)
    }
  }
  ok(["calendars": lists(store, .event), "events": events])

case "reminders":
  requireFull(.reminder)
  let store = EKEventStore()
  let calendars = chosenCalendars(store, .reminder, ids("lists"))
  var found: [EKReminder] = []
  if calendars == nil || !(calendars!.isEmpty) {
    let lock = NSLock()
    let open = wait(seconds: 15) { finished in
      store.fetchReminders(matching: store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: calendars)) { reminders in
        lock.lock(); found.append(contentsOf: reminders ?? []); lock.unlock()
        finished()
      }
    }
    if !open { fail("failed", "Reminders did not answer in time") }
    if let since = date("completedSince") {
      let done = wait(seconds: 15) { finished in
        store.fetchReminders(matching: store.predicateForCompletedReminders(withCompletionDateStarting: since, ending: nil, calendars: calendars)) { reminders in
          lock.lock(); found.append(contentsOf: reminders ?? []); lock.unlock()
          finished()
        }
      }
      if !done { fail("failed", "Reminders did not answer in time") }
    }
  }
  var reminders: [[String: Any]] = []
  for reminder in found.prefix(maxItems) {
    let id = reminder.calendarItemIdentifier
    guard isId(id) else { continue }
    var one: [String: Any] = ["id": id, "title": clean(reminder.title), "list": reminder.calendar.calendarIdentifier, "done": reminder.isCompleted, "due": dueWords(reminder), "doneAt": NSNull()]
    if reminder.isCompleted, let at = reminder.completionDate { one["doneAt"] = isoOut.string(from: at) }
    reminders.append(one)
  }
  ok(["lists": lists(store, .reminder), "reminders": reminders])

case "complete":
  requireFull(.reminder)
  guard let id = request["id"] as? String, isId(id), let done = request["done"] as? Bool else { fail("bad-request", "id and done") }
  let store = EKEventStore()
  guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { fail("not-found", "That reminder is not there any more") }
  reminder.isCompleted = done
  do { try store.save(reminder, commit: true) } catch { fail("failed", "Reminders did not take the change") }
  ok(["id": id, "done": reminder.isCompleted, "title": clean(reminder.title)])

case "add":
  requireFull(.reminder)
  guard let raw = request["title"] as? String else { fail("bad-request", "title") }
  let title = clean(raw)
  if title.isEmpty { fail("bad-request", "A reminder needs words") }
  let store = EKEventStore()
  var calendar = store.defaultCalendarForNewReminders()
  if let list = request["list"] as? String {
    guard isId(list), let chosen = store.calendar(withIdentifier: list), chosen.allowedEntityTypes.contains(.reminder) else { fail("not-found", "That list is not there any more") }
    calendar = chosen
  }
  guard let into = calendar else { fail("not-found", "Reminders has no list to add to") }
  let reminder = EKReminder(eventStore: store)
  reminder.title = title
  reminder.calendar = into
  if let due = request["due"] as? String {
    let parts = due.split(separator: "-").compactMap { Int($0) }
    guard parts.count == 3, due.count == 10 else { fail("bad-request", "due: a day, as 2026-11-22") }
    reminder.dueDateComponents = DateComponents(calendar: Calendar.current, year: parts[0], month: parts[1], day: parts[2])
  }
  do { try store.save(reminder, commit: true) } catch { fail("failed", "Reminders did not take the new reminder") }
  ok(["id": reminder.calendarItemIdentifier, "list": into.calendarIdentifier])

case "update":
  requireFull(.reminder)
  guard let id = request["id"] as? String, isId(id) else { fail("bad-request", "id") }
  let store = EKEventStore()
  guard let reminder = store.calendarItem(withIdentifier: id) as? EKReminder else { fail("not-found", "That reminder is not there any more") }
  if let raw = request["title"] {
    guard let words = raw as? String else { fail("bad-request", "title") }
    let title = clean(words)
    if title.isEmpty { fail("bad-request", "A reminder needs words") }
    reminder.title = title
  }
  if let raw = request["due"] {
    let old = reminder.dueDateComponents.flatMap { Calendar.current.date(from: $0) }
    var moved: Date? = nil
    if raw is NSNull {
      reminder.dueDateComponents = nil
    } else {
      guard let due = raw as? String, due.count == 10 else { fail("bad-request", "due: a day, as 2026-11-22, or null") }
      let parts = due.split(separator: "-").compactMap { Int($0) }
      guard parts.count == 3 else { fail("bad-request", "due: a day, as 2026-11-22, or null") }
      // A time of day the reminder had stays with it on the new day.
      let hour = reminder.dueDateComponents?.hour
      let minute = reminder.dueDateComponents?.minute
      var next = DateComponents(calendar: Calendar.current, year: parts[0], month: parts[1], day: parts[2])
      if let hour = hour { next.hour = hour; next.minute = minute ?? 0 }
      reminder.dueDateComponents = next
      moved = Calendar.current.date(from: next)
    }
    // An alarm set at the old due moment (as Reminders sets one for a time of day) moves with it, or goes with the date.
    if let old = old, let alarms = reminder.alarms {
      for alarm in alarms {
        guard let at = alarm.absoluteDate, abs(at.timeIntervalSince(old)) < 60 else { continue }
        reminder.removeAlarm(alarm)
        if let moved = moved { reminder.addAlarm(EKAlarm(absoluteDate: moved)) }
      }
    }
  }
  do { try store.save(reminder, commit: true) } catch { fail("failed", "Reminders did not take the change") }
  ok(["id": id, "title": clean(reminder.title), "due": dueWords(reminder)])

default:
  fail("bad-request", "Not an operation of this helper")
}
