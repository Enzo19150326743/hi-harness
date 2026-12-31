import Foundation
import CoreGraphics

@main struct NativeComputerUseCheck {
    @MainActor static func main() async throws {
        let endpoint = ComputerUseConnection.endpoint
        for url in ["http://example.org", "https://foo:bar@example.org",
                    "http://127.0.0.1?token=bad", "http://127.0.0.1/other"] {
            precondition(endpoint(url, true) == nil)
        }
        precondition(endpoint("https://example.org", false) == nil)
        precondition(endpoint("https://example.org", true)?.absoluteString == "wss://example.org/v1/devices/executor")

        let target: [String: Any] = ["appId": "org.example.Card", "windowId": 42]
        for action: [String: Any] in [
            ["type": "click", "x": true, "y": 2],
            ["type": "click", "x": 1, "y": 2, "delivery_mode": "foreground"],
            ["type": "double_click", "x": 1, "y": 2, "scope": "desktop"],
            ["type": "long_press", "x": 1, "y": 2, "durationMs": 499],
            ["type": "drag", "fromX": 1, "fromY": 2, "toX": 4, "toY": -1],
            ["type": "swipe", "fromX": 1, "fromY": 2, "toX": 1, "toY": 2],
            ["type": "observe", "screenshot_out_file": "/tmp/example"],
            ["type": "key", "key": "q", "modifiers": ["cmd"]],
            ["type": "type", "text": "hello\nworld"]
        ] {
            precondition((try? ComputerUseAction(target.merging(action) { _, value in value })) == nil)
        }
        func input(_ type: String, _ fields: [String: Any]) throws -> ComputerUseAction {
            var action = target.merging(fields) { _, value in value }
            action["type"] = type
            return try ComputerUseAction(action)
        }
        let point = ["x": 18, "y": 24]
        let path = ["fromX": 18, "fromY": 264, "toX": 18, "toY": 24]
        let double = try input("double_click", point)
        precondition(double.tool == .click && double.arguments["count"] as? Int == 2)
        let hold = try input("long_press", point)
        precondition(hold.tool == .drag && hold.points.first == hold.points.last && hold.arguments["duration_ms"] as? Int == 800)
        let drag = try input("drag", path)
        precondition(drag.tool == .drag && drag.points == [CGPoint(x: 18, y: 264), CGPoint(x: 18, y: 24)])
        let swipe = try input("swipe", path)
        precondition(swipe.tool == .scroll && swipe.arguments["direction"] as? String == "down" && swipe.arguments["amount"] as? Int == 2)
        let hover = ComputerUseCursor.hover(CGPoint(x: -12, y: 8))
        precondition(Set(hover.keys) == ["x", "y", "button"] && hover["button"] as? String == "none")
        func window(_ id: UInt32, _ order: Int, x: Double = 10) -> ComputerUseWindow {
            ComputerUseWindow([
                "window_id": id, "pid": Int32(12), "is_on_screen": true, "z_index": order, "layer": 0,
                "bounds": ["x": x, "y": 20.0, "width": 500.0, "height": 350.0]
            ], pid: 12)!
        }
        let observed = window(42, 1)
        precondition(observed.isTopWindow(in: [observed]))
        precondition(!observed.isTopWindow(in: [window(57, 2), observed]))
        precondition(!observed.isTopWindow(in: [observed, window(57, 1)]))
        func visible(_ window: ComputerUseWindow) -> [String: Any] {
            [kCGWindowNumber as String: window.id, kCGWindowOwnerPID as String: window.pid,
             kCGWindowLayer as String: 0, kCGWindowBounds as String: window.frame.dictionaryRepresentation]
        }
        let rounded = window(42, 1, x: 10.5)
        precondition(observed.isTopWindow(in: [rounded]))
        precondition(rounded.matches(observed, visible: [visible(observed)]))
        precondition(!observed.matches(observed, visible: [visible(window(42, 1, x: 40))]))
        precondition(!observed.matches(observed, visible: [visible(window(57, 1))]))
        precondition(!observed.matches(observed, visible: [visible(observed), visible(window(57, 0))]))
        let canvas = try observed.observation([
            "structuredContent": ["pid": observed.pid, "window_id": observed.id],
            "content": [["type": "image", "mimeType": "image/jpeg", "data": "/9j/2Q=="]]
        ])
        precondition(canvas["tree"] as? String == "" && canvas["image"] != nil)

        let transport = LocalTransport()
        let channel = ComputerUseConnection(session: transport.session)
        channel.open(service: CommandLine.arguments[1], token: "test-token", agentId: "test-agent",
                     descriptor: false, isCurrent: { true })
        _ = await Task.detached { readLine() }.value
        channel.close()
        transport.session.invalidateAndCancel()
    }
}
