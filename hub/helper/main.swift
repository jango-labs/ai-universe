import Foundation
import EventKit

// Personal AI Hub — Apple Calendar & Reminders helper.
// Reads ONE JSON request on stdin, prints ONE JSON answer on stdout: {"ok":true,"data":...} or {"ok":false,"error":"..."}.
// It never reads event notes. It only touches what the Hub asks for by id.

struct HelperError: Error { let message: String; init(_ m: String) { message = m } }

let store = EKEventStore()
let utc = TimeZone(identifier: "UTC")!

func makeISO(fractional: Bool) -> ISO8601DateFormatter {
    let f = ISO8601DateFormatter()
    f.formatOptions = fractional ? [.withInternetDateTime, .withFractionalSeconds] : [.withInternetDateTime]
    f.timeZone = utc
    return f
}
let isoFrac = makeISO(fractional: true)
let isoPlain = makeISO(fractional: false)
func iso(_ d: Date) -> String { isoFrac.string(from: d) }
func parseDate(_ s: String?) -> Date? {
    guard let s = s else { return nil }
    return isoFrac.date(from: s) ?? isoPlain.date(from: s)
}
func need<T>(_ v: T?, _ what: String) throws -> T {
    guard let v = v else { throw HelperError("Missing or invalid \(what).") }
    return v
}
func nul(_ v: Any?) -> Any { v ?? NSNull() }

// ---------- authorization ----------

func statusName(_ s: EKAuthorizationStatus) -> String {
    switch s.rawValue {
    case 0: return "notDetermined"
    case 1: return "restricted"
    case 2: return "denied"
    case 3: return "fullAccess"
    case 4: return "writeOnly"
    default: return "notDetermined"
    }
}
func authStatus() -> [String: Any] {
    return ["events": statusName(EKEventStore.authorizationStatus(for: .event)),
            "reminders": statusName(EKEventStore.authorizationStatus(for: .reminder))]
}
func requestAccess() throws -> [String: Any] {
    let sem = DispatchSemaphore(value: 0)
    store.requestFullAccessToEvents { _, _ in sem.signal() }
    sem.wait()
    store.requestFullAccessToReminders { _, _ in sem.signal() }
    sem.wait()
    return authStatus()
}
func requireAccess(events: Bool = false, reminders: Bool = false) throws {
    if events && EKEventStore.authorizationStatus(for: .event).rawValue != 3 {
        throw HelperError("Calendar access has not been granted (status: \(statusName(EKEventStore.authorizationStatus(for: .event)))). Run: hub calendars authorize")
    }
    if reminders && EKEventStore.authorizationStatus(for: .reminder).rawValue != 3 {
        throw HelperError("Reminders access has not been granted (status: \(statusName(EKEventStore.authorizationStatus(for: .reminder)))). Run: hub calendars authorize")
    }
}

// ---------- JSON shaping ----------

func calJSON(_ c: EKCalendar) -> [String: Any] {
    return ["id": c.calendarIdentifier, "title": c.title, "account": nul(c.source?.title),
            "type": c.type == .calDAV ? "calDAV" : "other", "allowsModify": c.allowsContentModifications]
}
func eventJSON(_ e: EKEvent) -> [String: Any] {
    let attendees = e.attendees?.count ?? 0
    return [
        "id": e.eventIdentifier ?? "",
        "calendarId": e.calendar.calendarIdentifier,
        "title": e.title ?? "",
        "startUtc": iso(e.startDate), "endUtc": iso(e.endDate),
        "timezone": nul(e.timeZone?.identifier),
        "allDay": e.isAllDay,
        "location": nul(e.location),
        "hasAttendees": e.hasAttendees || attendees > 0,
        "attendeesCount": attendees,
        "isRecurring": e.hasRecurrenceRules || e.isDetached,
        "recurrenceSummary": nul(e.recurrenceRules?.first?.description),
        "url": nul(e.url?.absoluteString),
    ]
}
func reminderDue(_ r: EKReminder) -> (Date?, Bool) {
    guard let comps = r.dueDateComponents else { return (nil, false) }
    var cal = Calendar(identifier: .gregorian)
    cal.timeZone = comps.timeZone ?? TimeZone.current
    return (cal.date(from: comps), comps.hour == nil)
}
func reminderJSON(_ r: EKReminder) -> [String: Any] {
    let (due, allDay) = reminderDue(r)
    return [
        "id": r.calendarItemIdentifier,
        "listId": r.calendar.calendarIdentifier,
        "title": r.title ?? "",
        "dueUtc": nul(due.map(iso)),
        "dueAllDay": allDay,
        "completed": r.isCompleted,
        "completedAtUtc": nul(r.completionDate.map(iso)),
        "url": nul(r.url?.absoluteString),
    ]
}

// ---------- lookups ----------

func calendars(for type: EKEntityType, ids: [String]) throws -> [EKCalendar] {
    let cals = try ids.map { id -> EKCalendar in
        guard let c = store.calendar(withIdentifier: id) else { throw HelperError("Calendar not found: \(id)") }
        return c
    }
    return cals
}
/// Where the Hub's own calendar and lists live: iCloud when this Mac has it (so they reach the iPhone), otherwise a
/// writable account on this Mac (local only), so setup still works. The dashboard tells the owner which one was used.
func hubSource(for type: EKEntityType) throws -> EKSource {
    if let s = store.sources.first(where: { $0.sourceType == .calDAV && $0.title == "iCloud" }) { return s }
    let fallback = type == .event ? store.defaultCalendarForNewEvents?.source : store.defaultCalendarForNewReminders()?.source
    if let s = fallback { return s }
    if let s = store.sources.first(where: { $0.sourceType == .local }) { return s }
    throw HelperError("This Mac has no calendar account the Hub can use. Turn on Calendars in System Settings > Internet Accounts (or iCloud), then try again.")
}
func findEvent(id: String, occurrence: Date?) throws -> EKEvent? {
    if let occ = occurrence {
        let pred = store.predicateForEvents(withStart: occ.addingTimeInterval(-1), end: occ.addingTimeInterval(1), calendars: nil)
        if let e = store.events(matching: pred).first(where: { $0.eventIdentifier == id && abs($0.startDate.timeIntervalSince(occ)) < 1 }) { return e }
    }
    if let e = store.event(withIdentifier: id), !(e.hasRecurrenceRules || e.isDetached) { return e }
    return nil
}
func fetchReminders(_ pred: NSPredicate) -> [EKReminder] {
    let sem = DispatchSemaphore(value: 0)
    var out: [EKReminder] = []
    store.fetchReminders(matching: pred) { r in out = r ?? []; sem.signal() }
    sem.wait()
    return out
}
func span(_ s: String?) -> EKSpan { return s == "future" ? .futureEvents : .thisEvent }

func dueComponents(date: Date, allDay: Bool, tzName: String?) -> DateComponents {
    var cal = Calendar(identifier: .gregorian)
    let tz = tzName.flatMap { TimeZone(identifier: $0) } ?? TimeZone.current
    cal.timeZone = tz
    var c = cal.dateComponents(allDay ? [.year, .month, .day] : [.year, .month, .day, .hour, .minute], from: date)
    c.timeZone = tz
    return c
}

func applyDue(_ r: EKReminder, date: Date?, allDay: Bool, tz: String?) {
    for a in r.alarms ?? [] { r.removeAlarm(a) }
    guard let d = date else { r.dueDateComponents = nil; return }
    r.dueDateComponents = dueComponents(date: d, allDay: allDay, tzName: tz)
    // The alert lives in Reminders itself, so it still fires if the Hub is switched off.
    if !allDay { r.addAlarm(EKAlarm(absoluteDate: d)) }
}

// ---------- commands ----------

func handle(_ req: [String: Any]) throws -> Any {
    let cmd = try need(req["cmd"] as? String, "cmd")
    switch cmd {
    case "auth-status": return authStatus()
    case "request-access": return try requestAccess()

    case "calendars":
        try requireAccess(events: true)
        return store.calendars(for: .event).map(calJSON)
    case "reminder-lists":
        try requireAccess(reminders: true)
        return store.calendars(for: .reminder).map(calJSON)

    case "ensure-calendar", "ensure-reminder-list":
        let isEvent = cmd == "ensure-calendar"
        try requireAccess(events: isEvent, reminders: !isEvent)
        let name = try need(req["name"] as? String, "name")
        let type: EKEntityType = isEvent ? .event : .reminder
        let target = try hubSource(for: type)
        // Reuse one that already lives where the Hub wants it (iCloud when available), so turning iCloud on later creates a fresh one there.
        if let c = store.calendars(for: type).first(where: { $0.title == name && $0.allowsContentModifications && $0.source?.sourceIdentifier == target.sourceIdentifier }) { return calJSON(c) }
        let c = EKCalendar(for: type, eventStore: store)
        c.title = name
        c.source = target
        try store.saveCalendar(c, commit: true)
        return calJSON(c)

    case "events":
        try requireAccess(events: true)
        let ids = try need(req["calendarIds"] as? [String], "calendarIds")
        let start = try need(parseDate(req["start"] as? String), "start")
        let end = try need(parseDate(req["end"] as? String), "end")
        if ids.isEmpty { return [Any]() }
        let cals = try calendars(for: .event, ids: ids)
        let pred = store.predicateForEvents(withStart: start, end: end, calendars: cals)
        return store.events(matching: pred).map(eventJSON)

    case "event-get":
        try requireAccess(events: true)
        let id = try need(req["id"] as? String, "id")
        if let e = try findEvent(id: id, occurrence: parseDate(req["occurrenceStart"] as? String)) { return eventJSON(e) }
        return NSNull()

    case "event-create":
        try requireAccess(events: true)
        let calId = try need(req["calendarId"] as? String, "calendarId")
        let title = try need(req["title"] as? String, "title")
        let start = try need(parseDate(req["start"] as? String ?? req["startUtc"] as? String), "start")
        let end = try need(parseDate(req["end"] as? String ?? req["endUtc"] as? String), "end")
        let key = try need(req["idempotencyKey"] as? String, "idempotencyKey")
        let cal = try need(store.calendar(withIdentifier: calId), "calendar")
        guard cal.allowsContentModifications else { throw HelperError("That calendar is read-only.") }
        let tag = "hub://op/\(key)"
        let pred = store.predicateForEvents(withStart: start.addingTimeInterval(-86400), end: end.addingTimeInterval(86400), calendars: [cal])
        if let dup = store.events(matching: pred).first(where: { $0.url?.absoluteString == tag }) { return eventJSON(dup) }
        let e = EKEvent(eventStore: store)
        e.calendar = cal
        e.title = title
        e.startDate = start
        e.endDate = end
        e.isAllDay = (req["allDay"] as? Bool) ?? false
        if let tzn = req["timezone"] as? String, let tz = TimeZone(identifier: tzn) { e.timeZone = tz }
        if let loc = req["location"] as? String { e.location = loc }
        if let notes = req["notes"] as? String { e.notes = notes }
        e.url = URL(string: tag)
        try store.save(e, span: .thisEvent, commit: true)
        return eventJSON(e)

    case "event-update":
        try requireAccess(events: true)
        let id = try need(req["id"] as? String, "id")
        let e = try need(try findEvent(id: id, occurrence: parseDate(req["occurrenceStart"] as? String ?? req["occurrenceStartUtc"] as? String)), "event")
        guard e.calendar.allowsContentModifications else { throw HelperError("That calendar is read-only.") }
        if let t = req["title"] as? String { e.title = t }
        if let s = parseDate((req["startUtc"] as? String) ?? (req["start"] as? String)) { e.startDate = s }
        if let en = parseDate((req["endUtc"] as? String) ?? (req["end"] as? String)) { e.endDate = en }
        if req.keys.contains("location") { e.location = req["location"] as? String }
        try store.save(e, span: span(req["span"] as? String), commit: true)
        return eventJSON(e)

    case "event-delete":
        try requireAccess(events: true)
        let id = try need(req["id"] as? String, "id")
        let e = try need(try findEvent(id: id, occurrence: parseDate(req["occurrenceStart"] as? String)), "event")
        guard e.calendar.allowsContentModifications else { throw HelperError("That calendar is read-only.") }
        try store.remove(e, span: span(req["span"] as? String), commit: true)
        return NSNull()

    case "reminders":
        try requireAccess(reminders: true)
        let ids = try need(req["listIds"] as? [String], "listIds")
        if ids.isEmpty { return [Any]() }
        let cals = try calendars(for: .reminder, ids: ids)
        let since = parseDate(req["completedSince"] as? String)
        var out = fetchReminders(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: cals))
        out += fetchReminders(store.predicateForCompletedReminders(withCompletionDateStarting: since, ending: nil, calendars: cals))
        return out.map(reminderJSON)

    case "reminder-get":
        try requireAccess(reminders: true)
        let id = try need(req["id"] as? String, "id")
        if let r = store.calendarItem(withIdentifier: id) as? EKReminder { return reminderJSON(r) }
        return NSNull()

    case "reminder-create":
        try requireAccess(reminders: true)
        let listId = try need(req["listId"] as? String, "listId")
        let title = try need(req["title"] as? String, "title")
        let key = try need(req["idempotencyKey"] as? String, "idempotencyKey")
        let cal = try need(store.calendar(withIdentifier: listId), "list")
        let tag = "hub://op/\(key)"
        let recent = Date().addingTimeInterval(-3 * 86400)
        let existing = fetchReminders(store.predicateForIncompleteReminders(withDueDateStarting: nil, ending: nil, calendars: [cal]))
            + fetchReminders(store.predicateForCompletedReminders(withCompletionDateStarting: recent, ending: nil, calendars: [cal]))
        if let dup = existing.first(where: { $0.url?.absoluteString == tag }) { return reminderJSON(dup) }
        let r = EKReminder(eventStore: store)
        r.calendar = cal
        r.title = title
        r.url = URL(string: tag)
        if let notes = req["notes"] as? String { r.notes = notes }
        if let due = parseDate(req["dueUtc"] as? String) {
            applyDue(r, date: due, allDay: (req["dueAllDay"] as? Bool) ?? false, tz: req["timezone"] as? String)
        }
        try store.save(r, commit: true)
        return reminderJSON(r)

    case "reminder-update":
        try requireAccess(reminders: true)
        let id = try need(req["id"] as? String, "id")
        let r = try need(store.calendarItem(withIdentifier: id) as? EKReminder, "reminder")
        if let t = req["title"] as? String { r.title = t }
        if req.keys.contains("dueUtc") {
            if let d = parseDate(req["dueUtc"] as? String) {
                applyDue(r, date: d, allDay: (req["dueAllDay"] as? Bool) ?? false, tz: req["timezone"] as? String)
            } else {
                applyDue(r, date: nil, allDay: false, tz: nil)
            }
        }
        try store.save(r, commit: true)
        return reminderJSON(r)

    case "reminder-complete":
        try requireAccess(reminders: true)
        let id = try need(req["id"] as? String, "id")
        let r = try need(store.calendarItem(withIdentifier: id) as? EKReminder, "reminder")
        r.isCompleted = (req["completed"] as? Bool) ?? true
        try store.save(r, commit: true)
        return reminderJSON(r)

    case "reminder-delete":
        try requireAccess(reminders: true)
        let id = try need(req["id"] as? String, "id")
        let r = try need(store.calendarItem(withIdentifier: id) as? EKReminder, "reminder")
        try store.remove(r, commit: true)
        return NSNull()

    default:
        throw HelperError("Unknown command \(cmd).")
    }
}

func emit(_ obj: [String: Any]) {
    if let d = try? JSONSerialization.data(withJSONObject: obj, options: [.fragmentsAllowed]), let s = String(data: d, encoding: .utf8) {
        print(s)
    } else {
        print("{\"ok\":false,\"error\":\"Helper could not encode its answer.\"}")
    }
}

// ---------- entry ----------

if CommandLine.arguments.count > 1 && CommandLine.arguments[1] == "watch" {
    // Long-running: prints "changed" whenever the Calendar/Reminders database changes.
    let obs = NotificationCenter.default.addObserver(forName: .EKEventStoreChanged, object: store, queue: nil) { _ in
        print("changed"); fflush(stdout)
    }
    _ = obs
    print("ready"); fflush(stdout)
    RunLoop.main.run()
} else {
    let input = FileHandle.standardInput.readDataToEndOfFile()
    do {
        guard let req = try JSONSerialization.jsonObject(with: input) as? [String: Any] else { throw HelperError("Request must be a JSON object.") }
        let data = try handle(req)
        emit(["ok": true, "data": data])
    } catch let e as HelperError {
        emit(["ok": false, "error": e.message])
    } catch {
        emit(["ok": false, "error": error.localizedDescription])
    }
}
