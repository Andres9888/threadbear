/// Getting to the message a thread was opened at, from a search: how it's
/// going, and what stops it or starts it again. MessageSeek says which
/// messages to read on the way.
///
/// It's over for good once it's there, or once Mike does anything himself.
/// After that only his asking starts it again, never a connection coming
/// back, which moved the view from under him.
public struct Arrival: Sendable, Equatable {
    public enum Note: Sendable, Equatable {
        case finding
        /// It isn't in the thread any more.
        case gone
        /// Not in the pages read, so it asks before reading more.
        case further
        case failed
    }

    /// What to say over the thread, or nil once it's over.
    public private(set) var note: Note? = .finding
    /// Goes up each time it starts again.
    public private(set) var starts = 0
    /// He's done something since he last asked for it.
    private var hasActed = false

    public init() {}

    public var isFinding: Bool { note == .finding }

    /// He scrolled, tapped, typed, sent something or left. A note with a
    /// button on it stays, for him to press.
    public mutating func acted() {
        hasActed = true
        if note == .finding || note == .gone { note = nil }
    }

    public mutating func close() {
        hasActed = true
        note = nil
    }

    /// Try again, or Keep looking.
    public mutating func again() {
        hasActed = false
        start()
    }

    /// There's a connection again, or a new one, which never hears what the
    /// old one asked.
    public mutating func reconnected() {
        guard !hasActed, note == .finding || note == .failed else { return }
        start()
    }

    /// It got there (nil), or couldn't.
    public mutating func ended(_ note: Note?) {
        if isFinding { self.note = note }
    }

    private mutating func start() {
        note = .finding
        starts += 1
    }
}
