/// The newest messages when they don't go on from the ones shown, as more
/// than a page of them came while the phone was away and Mike was reading
/// further up. They're read back until they meet what's shown and go in
/// under it (`MessageHistory.take`), so he keeps his place.
public struct CatchUp: Sendable, Equatable {
    public enum Step: Sendable, Equatable {
        /// They meet: put them in.
        case meets
        /// Ask for the messages before this one, after waiting so many seconds.
        case page(before: Int, wait: Double)
        /// Too far to read, or it keeps failing: what's shown stays, and
        /// Go to latest takes the newest page.
        case stop
    }

    /// Pages read back before it stops, of MessageSeek.pageRows each.
    static let pages = 10
    /// How long it waits after each page that couldn't be read, and then no more.
    static let waits: [Double] = [2, 6, 15]

    public private(set) var newer = MessageHistory()
    /// Goes up each time it starts again.
    public private(set) var starts = 0
    private var read = 0
    private var failures = 0

    public init(_ page: MessagePage) { newer.takeLive(page) }

    /// A new value of the live query meanwhile.
    public mutating func takeLive(_ page: MessagePage) { newer.takeLive(page) }

    public func next(for shown: MessageHistory) -> Step {
        if shown.meets(newer) { return .meets }
        guard let before = newer.nextBefore, let last = shown.live?.messages.last?.seq,
              // Every message has the number after the one before it, so a
              // gap too long for the pages left isn't worth starting on.
              before - last - 1 <= (Self.pages - read) * MessageSeek.pageRows,
              failures <= Self.waits.count else { return .stop }
        return .page(before: before, wait: failures == 0 ? 0 : Self.waits[failures - 1])
    }

    public mutating func take(_ page: MessagePage, before: Int) {
        read += 1
        failures = 0
        newer.takeOlder(page, before: before)
    }

    public mutating func failed() { failures += 1 }

    /// There's a connection again, or a new one.
    public mutating func reconnected() {
        failures = 0
        starts += 1
    }
}
