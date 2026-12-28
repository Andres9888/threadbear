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
    /// for the latest, sends, or opens the thread at a message with the end
    /// on screen; never because what's above the end got shorter.
    public private(set) var follows = true
    /// The end is on screen: Go to latest shows without it.
    public private(set) var isAtEnd = true
    /// The last thing to happen was his tap in the thread, so a change of size
    /// is something he opened.
    private var hasTapped = false

    public init() {}

    /// Who moved the list.
    public enum Mover: Sendable { case app, him, unsure }

    /// The list moved, or what's in it changed size. `byApp`: to where the app
    /// put it. `scrolling`: under a finger, or gliding. Any other move is his,
    /// as a status bar tap and a screen reader's scroll have no finger to go by.
    /// Unsure: off the end with nothing scrolling, while it follows. A page
    /// that comes as the screen slides in throws the list up and straight
    /// back, so it's him only if it stays there.
    @discardableResult
    public mutating func moved(from old: Place, to new: Place, byApp: Bool = false, scrolling: Bool = true) -> Mover {
        isAtEnd = new.isAtBottom
        guard old.contentHeight == new.contentHeight, old.visibleHeight == new.visibleHeight else {
            // A message coming in or the keyboard leaves the end further off
            // for a moment, and it's scrolled to. What he opened isn't.
            if hasTapped, !isAtEnd { follows = false }
            return .app
        }
        let by = new.visibleBottom - old.visibleBottom
        // While it follows, down is it following, and a little up with the end
        // still on screen is it settling. Up from past the end is what's in it
        // having got shorter.
        guard !byApp, abs(by) >= 1, !(follows && (by > 0 || isAtEnd)), !(by < 0 && old.fromBottom <= -1 && isAtEnd) else { return .app }
        if follows, !scrolling { return .unsure }
        hasTapped = false
        follows = isAtEnd
        return .him
    }

    public mutating func tapped() { hasTapped = true }

    /// New messages are about to go in.
    public mutating func messagesCame() { hasTapped = false }

    /// It's going to a message found in a search, or it was him: what comes in
    /// doesn't pull it off.
    public mutating func leaveEnd() { follows = false }

    /// It's at that message, or his own scroll is over.
    public mutating func cameToRest() { if isAtEnd { follows = true } }

    /// He sent a message or went to the latest, so he wants to see what comes.
    public mutating func goToEnd() {
        follows = true
        hasTapped = false
    }
}
