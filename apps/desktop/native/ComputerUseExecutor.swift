import AppKit
import ApplicationServices

private typealias Record = [String: Any]

struct ComputerUseApplication {
    let id: String
    let pid: pid_t?

    static func validID(_ id: String) -> Bool {
        id.range(of: #"\A[A-Za-z0-9._-]{1,255}\z"#, options: .regularExpression) != nil
    }

    static func parse(_ configuration: String) -> [ComputerUseApplication]? {
        let entries = configuration.components(separatedBy: ",")
        guard entries.count <= 128 else { return nil }
        var apps: [ComputerUseApplication] = []
        for entry in entries {
            let parts = entry.trimmingCharacters(in: .whitespaces).components(separatedBy: "=")
            let id = parts[0]
            guard parts.count <= 2, validID(id),
                  !apps.contains(where: { $0.id == id }) else { return nil }
            var pid: pid_t?
            if parts.count == 2 {
                guard let number = pid_t(parts[1]), number > 0, String(number) == parts[1] else { return nil }
                pid = number
            }
            apps.append(ComputerUseApplication(id: id, pid: pid))
        }
        return apps
    }
}

private func number(_ value: Any?) -> NSNumber? {
    guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
    return value
}

// No driver-supplied arguments, arbitrary hotkeys, paths, or URLs cross this boundary.
struct ComputerUseAction {
    let type: String
    let appId: String?
    let windowId: UInt32?
    let tool: ComputerUseDriver.Tool?
    private(set) var points: [CGPoint] = []
    let arguments: [String: Any]

    init(_ input: [String: Any]) throws {
        let invalid = ComputerUseError("invalid_action")
        guard let action = input["type"] as? String else { throw invalid }
        var allowed: Set<String> = ["type"]
        var fields: Record = [:]
        type = action
        appId = input["appId"] as? String
        windowId = number(input["windowId"]) as? UInt32
        if action != "apps" && action != "status" {
            guard let appId, ComputerUseApplication.validID(appId) else { throw invalid }
            allowed.insert("appId")
        }
        if !["status", "apps", "open", "windows"].contains(action) {
            guard let windowId, windowId > 0 else { throw invalid }
            allowed.insert("windowId")
        }
        func point(_ x: String, _ y: String) throws -> CGPoint {
            allowed.formUnion([x, y])
            guard let px = number(input[x])?.doubleValue, let py = number(input[y])?.doubleValue,
                  (0..<65536).contains(px), (0..<65536).contains(py) else { throw invalid }
            return CGPoint(x: px, y: py)
        }
        func duration(minimum: Int, fallback: Int) throws -> Int {
            allowed.insert("durationMs")
            guard let ms = number(input["durationMs"] ?? fallback) as? Int,
                  (minimum...2000).contains(ms) else { throw invalid }
            return ms
        }
        switch action {
        case "status", "apps", "open", "windows", "observe": tool = nil
        case "type":
            tool = .type
            guard let text = input["text"] as? String, (1...1000).contains(text.utf16.count),
                  text.rangeOfCharacter(from: .controlCharacters) == nil else { throw invalid }
            allowed.insert("text")
            fields = ["text": text, "literal": true]
        case "key":
            tool = .key
            guard let key = input["key"] as? String,
                  let modifiers = (input["modifiers"] ?? [String]()) as? [String],
                  Set(modifiers).count == modifiers.count,
                  Self.permits(key.lowercased(), Set(modifiers)) else { throw ComputerUseError("key_not_allowed") }
            allowed.formUnion(["key", "modifiers"])
            fields = ["key": key.lowercased(), "modifiers": modifiers]
        case "click", "double_click":
            tool = .click
            let at = try point("x", "y")
            points = [at]
            fields = ["x": at.x, "y": at.y, "count": action == "double_click" ? 2 : 1]
        case "long_press", "drag", "swipe":
            let hold = action == "long_press"
            let start = hold ? try point("x", "y") : try point("fromX", "fromY")
            let end = hold ? start : try point("toX", "toY")
            guard hold || start != end else { throw invalid }
            points = [start, end]
            if action == "swipe" {
                tool = .scroll
                // Finger movement is opposite to scrolling. Driver 0.86 uses 120 pixels per line.
                let dx = start.x - end.x, dy = start.y - end.y
                let direction = abs(dx) > abs(dy) ? (dx > 0 ? "right" : "left") : (dy > 0 ? "down" : "up")
                let lines = Int((max(abs(dx), abs(dy)) / 120).rounded())
                fields = ["x": start.x, "y": start.y, "direction": direction, "amount": min(50, max(1, lines))]
            } else {
                tool = .drag
                let ms = try duration(minimum: hold ? 500 : 100, fallback: hold ? 800 : 600)
                fields = ["from_x": start.x, "from_y": start.y, "to_x": end.x, "to_y": end.y, "duration_ms": ms]
                // One stationary drag step keeps the button down until release.
                if hold { fields["steps"] = 1 }
            }
        default: throw invalid
        }
        guard Set(input.keys).isSubset(of: allowed) else { throw invalid }
        arguments = fields
    }

    private static func permits(_ key: String, _ modifiers: Set<String>) -> Bool {
        let arrows = ["left", "right", "up", "down"]
        if modifiers == ["cmd"] { return ["a", "z", "f", "l", "t", "r"].contains(key) || arrows.contains(key) }
        if modifiers == ["cmd", "shift"] { return key == "z" || arrows.contains(key) }
        if modifiers.contains("alt") { return modifiers.isSubset(of: ["alt", "shift"]) && arrows.contains(key) }
        guard modifiers.isSubset(of: ["shift"]) else { return false }
        return arrows.contains(key) || ["enter", "return", "tab", "delete", "backspace", "space", "escape", "home", "end", "pageup", "pagedown"].contains(key)
            || (key.utf8.count == 1 && "abcdefghijklmnopqrstuvwxyz0123456789.,/;'-=+*[]".contains(key))
    }
}

@MainActor final class ComputerUseExecutor {
    private let apps: [ComputerUseApplication]?
    private var driver: ComputerUseDriver?
    private var closed = false
    private var processes: [String: NSRunningApplication] = [:]
    private var observed: ComputerUseWindow?
    private let indicator = ComputerUseIndicator()
    private let cursor = ComputerUseCursor()

    private static func eligible(_ app: NSRunningApplication) -> Bool {
        guard let bundle = app.bundleIdentifier, app.activationPolicy == .regular,
              app.processIdentifier > 0, !app.isTerminated, app != NSRunningApplication.current,
              bundle != Bundle.main.bundleIdentifier else { return false }
        return ComputerUseApplication.validID(bundle)
    }

    private func applications() -> [[String: String]] {
        if let apps {
            return apps.map { target in
                let url = NSWorkspace.shared.urlForApplication(withBundleIdentifier: target.id)
                let name = url?.deletingPathExtension().lastPathComponent ?? target.id
                return ["appId": target.id, "name": (1...256).contains(name.utf16.count) ? name : target.id]
            }
        }
        var seen = Set<String>()
        var results: [[String: String]] = []
        for app in NSWorkspace.shared.runningApplications {
            guard Self.eligible(app), let bundle = app.bundleIdentifier, seen.insert(bundle).inserted else { continue }
            let name = app.localizedName ?? bundle
            results.append(["appId": bundle, "name": (1...256).contains(name.utf16.count) ? name : bundle])
            if results.count == 128 { break }
        }
        return results
    }

    init(restriction: String?) throws {
        if let restriction {
            guard let allowed = ComputerUseApplication.parse(restriction) else { throw ComputerUseError("invalid_request") }
            apps = allowed
        } else {
            apps = nil
        }
    }

    private func clearTarget() {
        observed = nil
        indicator.hide()
        cursor.close()
    }

    func cancel() {
        closed = true
        clearTarget()
        driver?.cancel()
    }

    func shutdown() async throws {
        try await driver?.shutdown()
    }

    func execute(_ action: [String: Any]) async throws -> [String: Any] {
        guard !closed else { throw ComputerUseError("executor_unavailable") }
        do {
            return try await perform(ComputerUseAction(action))
        } catch {
            clearTarget()
            throw error
        }
    }

    private func resolve(_ target: ComputerUseApplication) throws -> NSRunningApplication {
        if let pinned = processes[target.id] {
            guard Self.eligible(pinned), pinned.bundleIdentifier == target.id else {
                throw ComputerUseError("application_unavailable")
            }
            return pinned
        }
        let matches = NSRunningApplication.runningApplications(withBundleIdentifier: target.id)
            .filter { Self.eligible($0) && (target.pid == nil || $0.processIdentifier == target.pid) }
        if matches.count > 1 {
            let visible = ComputerUseWindow.visibleOwners()
            let candidates = matches.filter { visible.contains($0.processIdentifier) }
            guard candidates.count == 1 else { throw ComputerUseError("ambiguous_application") }
            return candidates[0]
        }
        // Even with activates=false a cold-started app can take focus on launch.
        guard let app = matches.first else { throw ComputerUseError("application_unavailable") }
        return app
    }

    private static var requestedAccessibility = false
    private static var requestedRecording = false

    private func checkAccess() throws {
        try Task.checkCancellation()
        guard !closed else { throw ComputerUseError("executor_unavailable") }
        guard AXIsProcessTrusted() else {
            if !Self.requestedAccessibility {
                Self.requestedAccessibility = true
                let prompt = kAXTrustedCheckOptionPrompt.takeUnretainedValue() as String
                _ = AXIsProcessTrustedWithOptions([prompt: true] as CFDictionary)
            }
            throw ComputerUseError("accessibility_required")
        }
        guard CGPreflightScreenCaptureAccess() else {
            if !Self.requestedRecording {
                Self.requestedRecording = true
                if CGRequestScreenCaptureAccess() { return }
            }
            throw ComputerUseError("screen_recording_required")
        }
    }

    private func perform(_ action: ComputerUseAction) async throws -> Record {
        if action.type == "status" {
            return ["ok": true, "accessibility": AXIsProcessTrusted(),
                    "screenRecording": CGPreflightScreenCaptureAccess()]
        }
        if action.type == "apps" { return ["ok": true, "apps": applications()] }
        guard let appId = action.appId else { throw ComputerUseError("invalid_action") }
        let target: ComputerUseApplication
        if let apps {
            guard let allowed = apps.first(where: { $0.id == appId }) else { throw ComputerUseError("application_not_allowed") }
            target = allowed
        } else {
            target = ComputerUseApplication(id: appId, pid: nil)
        }
        try checkAccess()
        if driver == nil { driver = try ComputerUseDriver() }
        guard let driver else { throw ComputerUseError("driver_unavailable") }
        let app = try resolve(target)
        processes[appId] = app
        if observed?.pid != app.processIdentifier || (action.windowId != nil && observed?.id != action.windowId) {
            clearTarget()
        }
        if action.type == "open" { return ["ok": true] }

        let pid = app.processIdentifier
        func currentWindows() async throws -> [ComputerUseWindow] {
            let list = try await driver.call(.windows, ["pid": pid, "on_screen_only": true])
            guard let records = (list["structuredContent"] as? Record)?["windows"] as? [Record], !app.isTerminated else {
                throw ComputerUseError("application_unavailable")
            }
            return records.compactMap { ComputerUseWindow($0, pid: pid) }.sorted { $0.order > $1.order }
        }
        let windows = try await currentWindows()
        if action.type == "windows" {
            return ["ok": true, "windows": windows.prefix(128).map { $0.summary }]
        }
        guard let window = windows.first(where: { $0.id == action.windowId }) else { throw ComputerUseError("window_unavailable") }
        var input: Record = ["pid": pid, "window_id": window.id]
        try checkAccess()
        if action.type == "observe" {
            input["include_accessibility_tree"] = true
            input["include_screenshot"] = true
            input["tree_format"] = "markdown"
            input["max_image_dimension"] = 1400
            input["screenshot_format"] = "jpeg"
            observed = nil
            let snapshot = try await driver.call(.observe, input)
            guard !app.isTerminated else { throw ComputerUseError("application_unavailable") }
            let result = try window.observation(snapshot)
            try checkAccess()
            cursor.onDisconnect = { [weak self] in self?.clearTarget() }
            try await cursor.prepare()
            try checkAccess()
            guard !app.isTerminated, window.matches(window, visible: ComputerUseWindow.visibleWindows())
            else { throw ComputerUseError("window_unavailable") }
            observed = window
            indicator.didLoseWindow = { [weak self] in self?.clearTarget() }
            indicator.show(window, cursorPID: cursor.pid)
            return result
        }
        // Background delivery is scoped to the observed window. Do not activate
        // the app or retry input in the foreground if the target has changed.
        guard let observed, window.matches(observed, visible: ComputerUseWindow.visibleWindows()),
              window.isTopWindow(in: windows),
              !app.isTerminated, app.bundleIdentifier == appId
        else { throw ComputerUseError("window_unavailable") }
        guard let tool = action.tool else { throw ComputerUseError("invalid_action") }
        if let start = action.points.first {
            guard action.points.allSatisfy({ $0.x < window.width && $0.y < window.height })
            else { throw ComputerUseError("point_out_of_bounds") }
            try await cursor.move(to: CGPoint(x: window.frame.minX + start.x, y: window.frame.minY + start.y))
            // A dialog can appear while the cursor animates without moving the old window.
            let refreshed = try await currentWindows()
            try checkAccess()
            guard self.observed != nil, !app.isTerminated, app.bundleIdentifier == appId,
                  window.isTopWindow(in: refreshed),
                  window.matches(observed, visible: ComputerUseWindow.visibleWindows())
            else { throw ComputerUseError("window_unavailable") }
            // The SDK maps this logical grid into its own most recent screenshot pixels.
            input["coordinate_space"] = ["width": window.width, "height": window.height]
        }
        input["delivery_mode"] = "background"
        input.merge(action.arguments) { _, value in value }
        _ = try await driver.call(tool, input)
        return ["ok": true]
    }
}

struct ComputerUseWindow {
    let id: UInt32
    let pid: pid_t
    let frame: CGRect
    var width: Double { frame.width }
    var height: Double { frame.height }
    let order: Int
    var summary: [String: Any] { ["windowId": id, "width": width, "height": height] }

    init?(_ item: [String: Any], pid: pid_t) {
        guard let id = item["window_id"] as? UInt32, id > 0, item["pid"] as? Int32 == pid,
              item["layer"] as? Int == 0, item["is_on_screen"] as? Bool == true,
              item["on_current_space"] as? Bool != false, item["kind"] as? String == nil,
              let bounds = item["bounds"] as? Record, let x = bounds["x"] as? Double, let y = bounds["y"] as? Double,
              let width = bounds["width"] as? Double,
              let height = bounds["height"] as? Double, width > 0, height > 0, width <= 65536, height <= 65536
        else { return nil }
        self.id = id
        self.pid = pid
        self.frame = CGRect(x: x, y: y, width: width, height: height)
        self.order = item["z_index"] as? Int ?? -1
    }

    static func visibleWindows() -> [[String: Any]] {
        CGWindowListCopyWindowInfo([.optionOnScreenOnly, .excludeDesktopElements], kCGNullWindowID) as? [Record] ?? []
    }

    static func visibleOwners() -> Set<pid_t> {
        Set(visibleWindows().compactMap { row in
            guard row[kCGWindowLayer as String] as? Int == 0 else { return nil }
            return row[kCGWindowOwnerPID as String] as? pid_t
        })
    }

    func isTopWindow(in windows: [ComputerUseWindow]) -> Bool {
        guard let first = windows.first, first.id == id, first.pid == pid, matchesFrame(first.frame),
              first.order >= 0 else { return false }
        return windows.dropFirst().allSatisfy { $0.order >= 0 && $0.order < first.order }
    }

    // Driver and WindowServer may round the edges of a window differently.
    private func matchesFrame(_ other: CGRect) -> Bool {
        abs(frame.minX - other.minX) <= 1 && abs(frame.minY - other.minY) <= 1 &&
        abs(frame.maxX - other.maxX) <= 1 && abs(frame.maxY - other.maxY) <= 1
    }

    func matches(_ observed: ComputerUseWindow, visible: [[String: Any]]) -> Bool {
        guard observed.id == id, observed.pid == pid, matchesFrame(observed.frame) else { return false }
        let windows = visible.compactMap { row -> (id: UInt32, frame: CGRect)? in
            guard row[kCGWindowOwnerPID as String] as? Int32 == pid, row[kCGWindowLayer as String] as? Int == 0,
                  let number = row[kCGWindowNumber as String] as? UInt32,
                  let bounds = row[kCGWindowBounds as String] as? Record,
                  let rect = CGRect(dictionaryRepresentation: bounds as CFDictionary) else { return nil }
            return (number, rect)
        }
        guard let live = windows.first(where: { $0.id == id }), matchesFrame(live.frame) else { return false }
        return !windows.contains { $0.id != id && $0.frame == live.frame }
    }

    func observation(_ snapshot: [String: Any]) throws -> [String: Any] {
        guard let fields = snapshot["structuredContent"] as? Record, fields["pid"] as? Int32 == pid,
              fields["window_id"] as? UInt32 == id, fields["on_current_space"] as? Bool != false
        else { throw ComputerUseError("window_unavailable") }
        if let error = fields["screenshot_error"] as? Record, let reason = error["reason"] as? String {
            // The SDK's direct-capture consent check is separate from TCC. The
            // host chooses whether to permit a system alert at launch.
            for code in ["direct_capture_consent_required", "direct_capture_consent_unreadable"] where reason.hasPrefix(code + ":") {
                throw ComputerUseError(code)
            }
        }
        let tree = fields["tree_markdown"] as? String ?? ""
        guard fields["screenshot_frame_valid"] as? Bool != false,
              let content = snapshot["content"] as? [Record], let image = content.first(where: { $0["type"] as? String == "image" }),
              let mime = image["mimeType"] as? String, ["image/png", "image/jpeg"].contains(mime),
              let data = image["data"] as? String, (4...4 * 1024 * 1024).contains(data.utf8.count)
        else { throw ComputerUseError("window_capture_unavailable") }
        return ["ok": true, "width": width, "height": height,
                "tree": String(decoding: tree.utf16.prefix(32000), as: UTF16.self),
                "image": ["mimeType": mime, "data": data]]
    }
}
