import Darwin
import Foundation

/// Bounded, single-flight JSON lines over private pipes. Each owner closes its child with the turn.
@MainActor final class ComputerUseWorker {
    private let process: Process
    private let unavailable: String
    var pid: pid_t { process.processIdentifier }
    private let input = Pipe()
    private let output = Pipe()
    private var pending: CheckedContinuation<[String: Any], Error>?
    private var deadline: Task<Void, Never>?
    private var closed = false
    var onDisconnect: (() -> Void)?

    init(process: Process, unavailable: String) throws {
        self.process = process
        self.unavailable = unavailable
        guard fcntl(input.fileHandleForWriting.fileDescriptor, F_SETNOSIGPIPE, 1) == 0 else {
            throw ComputerUseError(unavailable)
        }
        process.standardInput = input
        process.standardOutput = output
        process.standardError = FileHandle.nullDevice
        process.terminationHandler = { [weak self] _ in
            Task { @MainActor in self?.disconnect() }
        }
        do {
            try process.run()
        } catch {
            throw ComputerUseError(unavailable)
        }
    }

    // FileHandle.read(upToCount:) may wait for a full buffer on a live pipe.
    // read(2) returns the bytes available now. Only one reply may be outstanding.
    nonisolated static func readReply(from reader: FileHandle) throws -> Data {
        let limit = 6 * 1024 * 1024
        var buffer = [UInt8](repeating: 0, count: 65536)
        var line = Data()
        while line.count < limit {
            let count = buffer.withUnsafeMutableBytes { bytes in
                Darwin.read(reader.fileDescriptor, bytes.baseAddress, min(bytes.count, limit - line.count))
            }
            if count < 0 && errno == EINTR { continue }
            guard count > 0 else { break }
            let chunk = buffer.prefix(count)
            if let newline = chunk.firstIndex(of: 10) {
                guard newline == count - 1 else { break }
                line.append(contentsOf: chunk.dropLast())
                if !line.isEmpty { return line }
                break
            }
            line.append(contentsOf: chunk)
        }
        throw ComputerUseError("invalid_response")
    }

    func request(_ frame: [String: Any], timeout: Int) async throws -> [String: Any] {
        guard !closed, pending == nil, process.isRunning else { throw ComputerUseError(unavailable) }
        var bytes = try JSONSerialization.data(withJSONObject: frame, options: [.withoutEscapingSlashes])
        bytes.append(10)
        guard bytes.count <= 16384 else { throw ComputerUseError("invalid_action") }
        let writer = input.fileHandleForWriting, reader = output.fileHandleForReading
        return try await withCheckedThrowingContinuation { reply in
            pending = reply
            deadline = Task { [weak self] in
                do { try await Task.sleep(for: .seconds(timeout)) } catch { return }
                self?.disconnect()
            }
            // One outstanding request and one bounded JSON line. Never block AppKit on child I/O.
            Task { [weak self] in
                do {
                    let data = try await Task.detached(priority: .userInitiated) { [bytes] in
                        try writer.write(contentsOf: bytes)
                        return try Self.readReply(from: reader)
                    }.value
                    guard let self, !self.closed else { return }
                    guard let value = try JSONSerialization.jsonObject(with: data) as? [String: Any] else {
                        throw ComputerUseError("invalid_response")
                    }
                    self.deadline?.cancel()
                    self.pending?.resume(returning: value)
                    self.pending = nil
                } catch { self?.disconnect() }
            }
        }
    }

    private func disconnect() {
        guard !closed else { return }
        let notify = onDisconnect
        close()
        notify?()
    }

    func close() {
        guard !closed else { return }
        closed = true
        onDisconnect = nil
        deadline?.cancel()
        pending?.resume(throwing: ComputerUseError(unavailable))
        pending = nil
        try? input.fileHandleForWriting.close()
        if process.isRunning { process.terminate() }
    }
}
