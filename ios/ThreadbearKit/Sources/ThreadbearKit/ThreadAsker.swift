import Foundation
import Observation

/// Sends the search's question (ThreadAsk) and keeps its answer: once typing
/// pauses, and again only when ThreadAsk says so.
@MainActor @Observable public final class ThreadAsker {
    public private(set) var ask = ThreadAsk()
    @ObservationIgnored public var send: (String) async throws -> [FoundThread] = { _ in [] }
    @ObservationIgnored private var timer: Task<Void, Never>?
    @ObservationIgnored private var sending: (question: ThreadAsk.Question, task: Task<Void, Never>)?
    private let now: () -> Date
    private let sleep: @Sendable (Double) async throws -> Void

    public init(now: @escaping () -> Date = { .now }, sleep: @escaping @Sendable (Double) async throws -> Void = { try await Task.sleep(for: .seconds($0)) }) {
        self.now = now
        self.sleep = sleep
    }

    deinit {
        timer?.cancel()
        sending?.task.cancel()
    }

    public func change(_ change: (inout ThreadAsk, Date) -> Void) {
        let before = ask.wakeAt
        var next = ask
        change(&next, now())
        if next != ask { ask = next }
        if let sending, !next.awaits(sending.question) {
            sending.task.cancel()
            self.sending = nil
        }
        guard next.wakeAt != before || timer == nil else { return }
        timer?.cancel()
        timer = nil
        guard let at = next.wakeAt else { return }
        let wait = max(0, at.timeIntervalSince(now()))
        timer = Task { [weak self, sleep] in
            try? await sleep(wait)
            guard !Task.isCancelled else { return }
            self?.wake(at)
        }
    }

    /// The wait for `at` is over, whatever the clock says: it isn't the one
    /// that timed it, and by a hair or a correction can still be short of it.
    private func wake(_ at: Date) {
        timer = nil
        var question: ThreadAsk.Question?
        change { question = $0.due(now: max($1, at)) }
        guard let question else { return }
        sending = (question, Task { [weak self, send] in
            do {
                let rows = try await send(question.text)
                self?.change { $0.answered(question, rows, now: $1) }
            } catch {
                self?.change { ask, _ in ask.failed(question) }
            }
        })
    }
}
