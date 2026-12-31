import Foundation

struct ComputerUseError: Error {
    let code: String
    init(_ code: String) { self.code = code }
}

private final class ComputerUseCompletion {
    let reply: CheckedContinuation<Data, Error>
    let api: HHComputerUseAPI

    init(_ reply: CheckedContinuation<Data, Error>, api: HHComputerUseAPI) {
        self.reply = reply
        self.api = api
    }

    // The Rust executor calls back exactly once after a successful submission.
    static let complete: CuaDriverCompletion = { context, status, result, error in
        let callback = Unmanaged<ComputerUseCompletion>.fromOpaque(context!).takeRetainedValue()
        var output = result, failure = error
        defer { callback.api.buffer_free(&output); callback.api.buffer_free(&failure) }
        guard status == 0, result.len <= 16 * 1024 * 1024 else {
            callback.reply.resume(throwing: ComputerUseError("driver_failed"))
            return
        }
        callback.reply.resume(returning: result.data.map { Data(bytes: $0, count: result.len) } ?? Data())
    }
}

@MainActor final class ComputerUseDriver {
    static let version = "0.86.0"
    private static let library: HHComputerUseAPI? = {
        var api = HHComputerUseAPI()
        guard let directory = Bundle.main.privateFrameworksURL,
              HHLoadComputerUseAPI(directory.appendingPathComponent("libcua_driver_sdk.dylib").path, &api)
        else { return nil }
        return api
    }()
    private let api: HHComputerUseAPI
    private var handle: OpaquePointer?
    private var operation: OpaquePointer?
    private var closed = false

    init() throws {
        guard let api = Self.library else { throw ComputerUseError("driver_unavailable") }
        self.api = api
        // macOS can ask for direct-capture consent when an observation needs it.
        setenv("CUA_DRIVER_ALLOW_CAPTURE_CONSENT_ALERT", "1", 1)
        var error = CuaDriverBuffer(), info = CuaDriverBuffer()
        defer { api.buffer_free(&error); api.buffer_free(&info) }
        guard api.create(nil, 0, &handle, &error) == 0, handle != nil,
              api.metadata_json(handle, &info, &error) == 0, let bytes = info.data,
              let metadata = try? JSONSerialization.jsonObject(with: Data(bytes: bytes, count: info.len)) as? [String: Any],
              metadata["embedded"] as? Bool == true, metadata["pid"] as? Int32 == getpid(),
              metadata["driver_version"] as? String == Self.version else {
            api.destroy(&handle)
            throw ComputerUseError("driver_unavailable")
        }
    }

    func cancel() {
        closed = true
        if let operation { api.operation_cancel(operation) }
    }

    func shutdown() async throws {
        defer { api.destroy(&handle) }
        _ = try await submit { callback, context, operation, error in
            api.shutdown(handle, callback, context, &operation, &error)
        }
    }

    private func submit(_ start: (CuaDriverCompletion, UnsafeMutableRawPointer, inout OpaquePointer?, inout CuaDriverBuffer) -> Int32) async throws -> Data {
        defer { api.operation_release(&operation) }
        return try await withCheckedThrowingContinuation { reply in
            let context = Unmanaged.passRetained(ComputerUseCompletion(reply, api: api))
            var error = CuaDriverBuffer()
            defer { api.buffer_free(&error) }
            if start(ComputerUseCompletion.complete, context.toOpaque(), &operation, &error) != 0 {
                context.release()
                reply.resume(throwing: ComputerUseError("driver_failed"))
            }
        }
    }

    enum Tool: String {
        case windows = "list_windows", observe = "get_window_state", click, drag, scroll
        case key = "press_key", type = "type_text"
    }

    func call(_ tool: Tool, _ arguments: [String: Any]) async throws -> [String: Any] {
        guard !closed, operation == nil else { throw ComputerUseError("driver_unavailable") }
        try Task.checkCancellation()
        let input = try JSONSerialization.data(withJSONObject: arguments)
        let bytes = try await submit { callback, context, operation, error in
            let name = tool.rawValue
            return name.utf8CString.withUnsafeBytes { key in
                input.withUnsafeBytes { body in
                    api.invoke(handle, key.bindMemory(to: UInt8.self).baseAddress, key.count - 1,
                               body.bindMemory(to: UInt8.self).baseAddress, body.count,
                               callback, context, &operation, &error)
                }
            }
        }
        try Task.checkCancellation()
        guard !closed, let response = try JSONSerialization.jsonObject(with: bytes) as? [String: Any],
              response["isError"] as? Bool != true, let fields = response["structuredContent"] as? [String: Any],
              fields["effect"] as? String != "refused", fields["error"] as? [String: Any] == nil
        else { throw ComputerUseError("driver_refused") }
        return response
    }
}
