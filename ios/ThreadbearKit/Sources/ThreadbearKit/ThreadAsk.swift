import Foundation

/// The search's question to the backend (phone:search): asked once typing
/// pauses, not a live query, which would run again on every message any
/// thread writes, as it looks in messages too. The website has the same
/// (web/src/search-once.ts). It holds no timer: ThreadAsker
/// calls `due` at `wakeAt`.
///
/// The answer has each thread as it was when asked, so its row there is used
/// only while no list here has the thread. Once a list that had it lets it go
/// (archived, say, or deleted), the row waits for a fresh answer, and the
/// same words are asked again. Nothing is remembered past that answer: a list
/// that was out of date costs one more question, never a missing thread.
public struct ThreadAsk: Sendable, Equatable {
    public enum Trouble: Sendable, Equatable {
        case offline, failed
        public var text: String {
            switch self {
            case .offline: "Offline, so older messages weren't searched"
            case .failed: "Couldn't search older messages"
            }
        }
    }

    /// One to send. Its number comes back with the answer: the same words can
    /// be asked twice, and only the last is waited for.
    public struct Question: Sendable, Equatable {
        public let number: Int
        public let text: String
    }

    static let pause = 0.3
    /// Between two questions with the same words, so threads coming and
    /// going all the time ask no more than this.
    static let gap = 2.0
    static let lateAfter = 10.0
    /// A connection still being made, or made again on coming back, isn't
    /// called offline.
    static let offlineAfter = 2.0

    public private(set) var text = ""
    /// Nil until these words have had an answer. An older one to the same
    /// words stays while they're asked again.
    public private(set) var found: [FoundThread]?
    /// A question is wanted or out. With `trouble`, why there's nothing to
    /// wait for.
    public private(set) var asking = false
    /// What the lists had when last told, and the found threads waiting for a
    /// fresh answer.
    private var listed: Set<String> = []
    private var left: Set<String> = []
    private var online = true
    private var offline = false
    private var offlineAt: Date?
    private var out = false
    /// The last one failed, or has had no answer in time.
    private var broken = false
    private var asked = 0
    private var askedAt = Date.distantPast
    /// Those that left a list while the question was out, so its answer may
    /// be from before.
    private var leftSince: Set<String> = []
    private var askAt: Date?
    private var lateAt: Date?

    public init() {}

    public var trouble: Trouble? { !asking ? nil : offline ? .offline : broken ? .failed : nil }

    /// The found threads whose row here isn't to be used yet: a list has
    /// them, or had a moment ago.
    public var unsettled: Set<String> { listed.union(left) }

    /// Whether an answer to this one would still be used.
    func awaits(_ question: Question) -> Bool { out && question.number == asked }

    /// When `due` next has something to do.
    public var wakeAt: Date? { [askAt, lateAt, offlineAt].compactMap { $0 }.min() }

    public mutating func want(_ text: String, now: Date) {
        guard text != self.text else { return }
        drop()
        self.text = text
        found = nil
        asking = false
        left = []
        if !text.isEmpty { again(0, now: now) }
    }

    /// Every thread the lists here have.
    public mutating func lists(_ ids: Set<String>, now: Date) {
        let gone = listed.subtracting(ids)
        listed = ids
        leftSince.formUnion(gone)
        waitFor(gone, now: now)
    }

    /// Whether there's a connection. Nothing is sent without one, and what's
    /// still wanted goes once it's back.
    public mutating func connected(_ online: Bool, now: Date) {
        guard online != self.online else { return }
        self.online = online
        offline = false
        offlineAt = online ? nil : now + Self.offlineAfter
        guard asking else { return }
        drop()
        if online { again(Self.gap, now: now) }
    }

    /// The phone's client was replaced by a new one, which never hears what
    /// the old one asked.
    public mutating func reconnected(now: Date) {
        guard asking else { return }
        drop()
        again(Self.gap, now: now)
    }

    /// What's due by now, and the question to send if that's one.
    public mutating func due(now: Date) -> Question? {
        if let at = offlineAt, at <= now {
            offlineAt = nil
            offline = true
        }
        if let at = lateAt, at <= now {
            lateAt = nil
            broken = true
        }
        guard let at = askAt, at <= now else { return nil }
        askAt = nil
        out = true
        broken = false
        asked += 1
        askedAt = now
        leftSince = []
        lateAt = now + Self.lateAfter
        return Question(number: asked, text: text)
    }

    public mutating func answered(_ question: Question, _ rows: [FoundThread], now: Date) {
        // Something else has been typed since, or it's been asked again.
        guard question.number == asked else { return }
        // It may have been late, with another about to go.
        drop()
        found = rows
        asking = false
        left = []
        waitFor(leftSince, now: now)
    }

    public mutating func failed(_ question: Question) {
        guard question.number == asked else { return }
        lateAt = nil
        out = false
        broken = true
    }

    private mutating func drop() {
        askAt = nil
        lateAt = nil
        asked += 1
        out = false
        broken = false
    }

    /// Of the threads that left a list, the found ones wait for a fresh answer.
    private mutating func waitFor(_ gone: Set<String>, now: Date) {
        let more = gone.subtracting(left).subtracting(listed).intersection((found ?? []).map(\.thread.threadId))
        guard !more.isEmpty else { return }
        left.formUnion(more)
        again(Self.gap, now: now)
    }

    /// The words are wanted (again), after a pause and `gap` from the last
    /// question.
    private mutating func again(_ gap: Double, now: Date) {
        asking = true
        // One about to go will do. One that's out may be from before, which
        // its answer sees to.
        guard online, askAt == nil, !out || broken else { return }
        askAt = now + max(Self.pause, min(gap, (askedAt + gap).timeIntervalSince(now)))
    }
}
