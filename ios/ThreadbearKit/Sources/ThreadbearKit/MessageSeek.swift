import Foundation

/// Reading back to one message of a thread, opened from a search: which page
/// to ask for next, until it's there. The pages of one go are kept to one side
/// and go into the thread together, once it's found or the go is over.
public struct MessageSeek: Sendable, Equatable {
    public enum Next: Sendable, Equatable {
        /// Ask for the messages before this one.
        case page(before: Int)
        case found
        /// It isn't in the thread any more.
        case gone
        /// `pagesPerGo` read and still not there: it stops, until asked to go on.
        case further
    }

    /// Pages read before it stops and asks.
    /// Those of one go are one update of the thread, which holds the app still while
    /// SwiftUI makes the rows: 0.47 s for a page, 5.7 s for ten (a simulator
    /// on an M2, 28 Dec). CatchUp's limit too. Android's is ten.
    static let pagesPerGo = 3
    /// Messages in each, the same as Load earlier asks for.
    public static let pageRows = 200

    public let seq: Int
    private var read = 0
    /// What the thread's own messages began with when the first page was
    /// asked for, and everything read before that.
    private var from: Int?
    private var older: MessagePage?

    public init(seq: Int) { self.seq = seq }

    public mutating func next(in history: MessageHistory) -> Next {
        if history.messages.contains(where: { $0.seq == seq }) { return .found }
        // The thread started again from its newest, after a long time away.
        if from != history.firstSeq {
            from = history.firstSeq
            older = nil
        }
        if older?.messages.contains(where: { $0.seq == seq }) == true { return .found }
        guard let first = older?.messages.first?.seq ?? from, first > seq, older?.hasMore ?? history.hasMore else { return .gone }
        return read < Self.pagesPerGo ? .page(before: first) : .further
    }

    /// The messages before `before`, as asked for.
    public mutating func take(_ page: MessagePage, before: Int) {
        guard before == older?.messages.first?.seq ?? from else { return }
        read += 1
        let rows = page.messages.filter { $0.seq < before }
        // Nothing older in it, though it said there was more: reading it
        // again would say the same.
        older = MessagePage(messages: rows + (older?.messages ?? []), hasMore: page.hasMore && !rows.isEmpty,
                            images: page.images.filter { $0.seq < before } + (older?.images ?? []))
    }

    public mutating func goOn() { read = 0 }

    /// Puts what was read into the thread. False if there's nothing, or it
    /// doesn't go on from what's there.
    @discardableResult
    public mutating func place(in history: inout MessageHistory) -> Bool {
        defer { older = nil }
        guard let older, let from else { return false }
        return history.takeOlder(older, before: from)
    }
}
