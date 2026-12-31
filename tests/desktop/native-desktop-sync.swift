import Foundation

@main struct NativeSyncCheck {
    @MainActor static func main() async throws {
        let transport = LocalTransport()
        let sync = DesktopSync(transport: transport)
        let url = URL(string: CommandLine.arguments[1])!
        var step = 0
        var done = false
        var savedCursor: String?
        var handler: (([String: Any]) async throws -> Void)!
        handler = { envelope in
            guard envelope["type"] as? String == "message", let event = envelope["event"] as? [String: Any] else { fatalError("unexpected socket close") }
            if step == 0, event["type"] as? String == "snapshot" {
                let snapshot = event["snapshot"] as! [String: Any]
                savedCursor = snapshot["cursor"] as? String
                precondition(savedCursor == "agent-a:1")
                step = 1
                try await sync.ping(id: "first")
            } else if step == 1, event["type"] as? String == "pong" {
                step = 2
                sync.open(id: "second", url: url, token: "native-test-token", agentId: "agent-a", cursor: savedCursor, emit: handler)
            } else if step == 2, event["type"] as? String == "caught_up" {
                precondition(event["cursor"] as? String == "agent-a:2")
                step = 3
                sync.open(id: "third", url: url, token: "native-other-token", agentId: "agent-b", cursor: nil, emit: handler)
                sync.close(id: "first") // Late old-page cleanup must leave the new scope connected.
                sync.close(id: "second")
            } else if step == 3, event["type"] as? String == "snapshot" {
                let snapshot = event["snapshot"] as! [String: Any]
                precondition(snapshot["cursor"] as? String == "agent-b:1")
                done = true
                sync.close()
            }
        }
        sync.open(id: "first", url: url, token: "native-test-token", agentId: "agent-a", cursor: nil, emit: handler)
        for _ in 0..<1000 {
            if done { break }
            try await Task.sleep(nanoseconds: 10_000_000)
        }
        precondition(done, "native sync timed out")
        print("native WS auth, ping, cursor resume and scope cleanup passed")
        transport.session.invalidateAndCancel()
    }
}
