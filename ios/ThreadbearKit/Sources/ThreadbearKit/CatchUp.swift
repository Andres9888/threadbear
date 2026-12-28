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
        // Only pages count. The numbers have gaps (they're the runner's
        // events), so a big difference doesn't say how many messages it is.
        guard let before = newer.nextBefore, read < MessageSeek.pagesPerGo, failures <= Self.waits.count else { return .stop }
        return .page(before: before, wait: failures == 0 ? 0 : Self.waits[failures - 1])
    }

    public mutating func take(_ page: MessagePage, before: Int) {
        failures = 0
        // One that came too late isn't used, so doesn't count.
        if newer.takeOlder(page, before: before) { read += 1 }
    }

    public mutating func failed() { failures += 1 }

    /// There's a connection again, or a new one.
    public mutating func reconnected() {
        failures = 0
        starts += 1
    }
}
