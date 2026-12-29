import Foundation

/// Whether an open thread keeps up with what comes in: yes until Mike scrolls
/// up to read something, then not until he's back at the bottom or sends a
/// message. Every message and tool line used to scroll the thread to the
/// bottom, so reading back through a working one was impossible (24 Dec).
public struct NewestFollower: Equatable, Sendable {
    /// Where the list is: how tall what's in it is, how much of it shows, and
    /// how far what shows reaches down it.
    public struct Place: Equatable, Sendable {
        public var contentHeight: Double
        public var visibleHeight: Double
        public var visibleBottom: Double

        public init(contentHeight: Double, visibleHeight: Double, visibleBottom: Double) {
            self.contentHeight = contentHeight
            self.visibleHeight = visibleHeight
            self.visibleBottom = visibleBottom
        }

        /// From a scroll view's own numbers. `visibleHeight` is what shows
        /// between the title bar and the message box (`containerSize`). Its
        /// `visibleRect` runs on behind both, which counted 100 points up as
        /// still at the bottom, and the whole height of an open keyboard.
        public init(contentHeight: Double, visibleHeight: Double, offset: Double, topInset: Double) {
            self.init(contentHeight: contentHeight, visibleHeight: visibleHeight, visibleBottom: offset + topInset + visibleHeight)
        }

        var fromBottom: Double { contentHeight - visibleBottom }

        public var isAtBottom: Bool { fromBottom <= NewestFollower.nearBottom }
    }

    /// This close to the bottom counts as at it.
    static let nearBottom = 40.0

    /// What comes in is scrolled to. Starts when he scrolls to the end, asks
    /// for the latest, sends, puts the keyboard away and so sees the end, or
    /// opens the thread at a message with the end on screen; never because
    /// what's above the end got shorter.
    public private(set) var follows = true
    /// The end is on screen: Go to latest shows without it.
    public private(set) var isAtEnd = true
    /// He's just tapped in the thread, so what's in it changing height is
    /// something he opened. Forgotten after the first such change, or half a second.
    private var tappedAt: Date?
    /// The last move was off the end, with nothing scrolling (`Mover.unsure`).
    private var isUnsure = false

    public init() {}

    /// Who moved the list.
    public enum Mover: Sendable { case app, him, unsure }

    /// The list moved, or what's in it changed size. `byApp`: to where the app
    /// put it. `scrolling`: under a finger, or gliding. Any other move is his,
    /// as a status bar tap and a screen reader's scroll have no finger to go by.
    /// Unsure: off the end with nothing scrolling, while it follows. A page
    /// that comes as the screen slides in throws the list up and straight
    /// back, so it's him only if it stays there, or moves on: a status bar tap
    /// does every frame, and iOS doesn't call it scrolling.
    @discardableResult
    public mutating func moved(from old: Place, to new: Place, byApp: Bool = false, scrolling: Bool = true, at now: Date = .now) -> Mover {
        isAtEnd = new.isAtBottom
        if isAtEnd { isUnsure = false }
        if old.visibleHeight != new.visibleHeight {
            // The keyboard went, say, and there's the end. As it comes, the
            // end's off for a moment, and it's scrolled to.
            if old.contentHeight == new.contentHeight, new.visibleHeight > old.visibleHeight, isAtEnd { follows = true }
            return .app
        }
        if old.contentHeight != new.contentHeight {
            // A message coming in leaves the end further off for a moment, and
            // it's scrolled to. What he opened isn't.
            if let tappedAt, now.timeIntervalSince(tappedAt) < 0.5, !isAtEnd { follows = false }
            tappedAt = nil
            return .app
        }
        let by = new.visibleBottom - old.visibleBottom
        // While it follows, down is it following, and a little up with the end
        // still on screen is it settling. Up from past the end is what's in it
        // having got shorter.
        guard !byApp, abs(by) >= 1, !(follows && (by > 0 || isAtEnd)), !(by < 0 && old.fromBottom <= -1 && isAtEnd) else { return .app }
        if follows, !scrolling, !isUnsure {
            isUnsure = true
            return .unsure
        }
        isUnsure = false
        tappedAt = nil
        follows = isAtEnd
        return .him
    }

    public mutating func tapped(at now: Date = .now) { tappedAt = now }

    /// Messages, or a change to its cards, are about to go in.
    public mutating func contentCame() { tappedAt = nil }

    /// It's going to a message found in a search, or it was him: what comes in
    /// doesn't pull it off.
    public mutating func leaveEnd() {
        follows = false
        isUnsure = false
    }

    /// It's at that message.
    public mutating func arrived() { follows = isAtEnd }

    /// His own scroll is over.
    public mutating func cameToRest() { if isAtEnd { follows = true } }

    /// He sent a message or went to the latest, so he wants to see what comes.
    public mutating func goToEnd() {
        follows = true
        tappedAt = nil
        isUnsure = false
    }
}
