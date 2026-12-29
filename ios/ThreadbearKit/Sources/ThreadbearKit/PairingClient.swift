import Foundation

/// The Convex client a pairing uses now, for a change waiting for a
/// connection: the app makes a new client when it comes back, and the change
/// goes out on that one. Another pairing has its own.
final class PairingClient: @unchecked Sendable {
    /// How long a change waits. The client can take over five seconds to be
    /// back after a short gap, and a command must have failed before
    /// `PendingCommand.deadlineSeconds` says so. Short in tests.
    var wait: Duration = .seconds(15)
    private typealias Now = (transport: (any ConvexTransport)?, number: Int)
    private let lock = NSLock()
    private var now: Now
    private var listeners: [UUID: AsyncStream<Now>.Continuation] = [:]

    init(_ transport: any ConvexTransport) { now = (transport, 0) }

    /// Nil for good: nothing waiting goes anywhere.
    func use(_ transport: (any ConvexTransport)?) {
        lock.withLock {
            now = (transport, now.number + 1)
            listeners.values.forEach { $0.yield(now) }
        }
    }

    /// The client once it's connected, or nil if that takes too long, there's
    /// none any more, or the caller has given up.
    func connected() async -> (any ConvexTransport)? {
        let (ups, up) = AsyncStream.makeStream(of: Int.self)
        let clock = Task { [wait] in
            try? await Task.sleep(for: wait)
            up.finish()
        }
        let looking = Task {
            var states: Task<Void, Never>?
            for await (transport, number) in changes() {
                states?.cancel()
                guard let transport else { up.finish(); break }
                states = Task {
                    for await connected in transport.connectionStates() where connected { up.yield(number) }
                }
            }
            states?.cancel()
        }
        defer { clock.cancel(); looking.cancel() }
        for await number in ups {
            // Not one replaced just as it came up.
            if let transport = lock.withLock({ now.number == number ? now.transport : nil }), !Task.isCancelled { return transport }
        }
        return nil
    }

    private func changes() -> AsyncStream<Now> {
        let (stream, continuation) = AsyncStream.makeStream(of: Now.self, bufferingPolicy: .bufferingNewest(1))
        let id = UUID()
        lock.withLock {
            listeners[id] = continuation
            continuation.yield(now)
        }
        continuation.onTermination = { [weak self] _ in self?.lock.withLock { _ = self?.listeners.removeValue(forKey: id) } }
        return stream
    }
}
