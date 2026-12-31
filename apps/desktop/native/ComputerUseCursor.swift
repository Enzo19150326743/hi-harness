import Foundation

/// The embedded C ABI has no overlay host. Keep the version-matched official
/// renderer on a private pipe, separate from the in-process input driver.
@MainActor final class ComputerUseCursor {
    private var worker: ComputerUseWorker?
    var onDisconnect: (() -> Void)?
    var pid: pid_t? { worker?.pid }
    private var generation = ""
    private var sequence = 0

    func prepare() async throws {
        if worker != nil { return }
        guard let bundle = Bundle.main.bundleIdentifier else { throw ComputerUseError("cursor_unavailable") }
        let process = Process()
        generation = UUID().uuidString
        sequence = 0 // The initialization frame must always have request_id zero.
        process.executableURL = Bundle.main.bundleURL.appendingPathComponent("Contents/Helpers/cua-driver")
        process.arguments = ["__private-worker", "--generation", generation]
        let manager = FileManager.default
        process.currentDirectoryURL = manager.temporaryDirectory
        process.environment = [
            "HOME": manager.homeDirectoryForCurrentUser.path, "TMPDIR": manager.temporaryDirectory.path,
            "PATH": "/usr/bin:/bin", "LANG": "en_US.UTF-8"
        ]
        let child = try ComputerUseWorker(process: process, unavailable: "cursor_unavailable")
        worker = child
        child.onDisconnect = { [weak self] in
            self?.worker = nil
            self?.onDisconnect?()
        }
        let policy: [String: Any] = [
            "allowed_modes": ["standard"], "compatibility_mode": "standard",
            "unrestricted_acknowledged": false, "max_session_ttl_seconds": 900, "max_idle_ttl_seconds": 300
        ]
        let ready = try await request("initialize", arguments: [
            "host_bundle_id": bundle, "configured_driver": ["authorization": policy]
        ])
        guard ready["ready"] as? Bool == true, ready["host_bundle_id"] as? String == bundle,
              ready["pid"] as? pid_t == child.pid,
              (ready["metadata"] as? [String: Any])?["driver_version"] as? String == ComputerUseDriver.version
        else { throw ComputerUseError("cursor_unavailable") }
        _ = try await request("call", name: "set_agent_cursor", arguments: ["badge": ["show_session_label": false]])
    }

    // In 0.86 a buttonless click without a target only moves the agent cursor.
    // Never forward action fields: scope=desktop or a pid would also deliver input.
    static func hover(_ point: CGPoint) -> [String: Any] {
        ["button": "none", "x": point.x, "y": point.y]
    }

    func move(to point: CGPoint) async throws {
        _ = try await request("call", name: "click", arguments: Self.hover(point))
    }

    private func request(_ operation: String, name: String? = nil, arguments: [String: Any]) async throws -> [String: Any] {
        try Task.checkCancellation()
        guard let worker else { throw ComputerUseError("cursor_unavailable") }
        let id = sequence
        sequence += 1
        var frame: [String: Any] = [
            "protocol_version": 1, "request_id": id, "generation": generation,
            "operation": operation, "arguments": arguments
        ]
        frame["name"] = name
        let reply = try await worker.request(frame, timeout: operation == "initialize" ? 4 : 2)
        guard self.worker === worker, reply["protocol_version"] as? Int == 1, reply["request_id"] as? Int == id,
              reply["generation"] as? String == generation, reply["ok"] as? Bool == true,
              reply["completion"] as? String == "completed", let result = reply["result"] as? [String: Any],
              result["isError"] as? Bool != true else { throw ComputerUseError("cursor_unavailable") }
        return result
    }

    func close() {
        worker?.close()
        worker = nil
    }
}
