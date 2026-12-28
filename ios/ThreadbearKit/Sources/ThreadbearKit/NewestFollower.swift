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

    public private(set) var follows = true
    public private(set) var isHeld = false

    public init() {}

    /// Opened at a message found in a search: it stays there whatever comes
    /// in, wherever that is, until he scrolls (`release`), sends a message
    /// or goes to the latest.
    public mutating func hold() {
        follows = false
        isHeld = true
    }

    public mutating func release() { isHeld = false }

    /// The list moved, or what's in it changed size. At the bottom it follows,
    /// however it got there (a turn folding can leave it there). Otherwise only
    /// a move up with nothing resized is somebody scrolling away: a message
    /// coming in or the keyboard opening leaves the bottom further off too.
    public mutating func moved(from old: Place, to new: Place) {
        guard !isHeld else { return }
        if new.isAtBottom {
            follows = true
        } else if old.contentHeight == new.contentHeight, old.visibleHeight == new.visibleHeight, new.visibleBottom < old.visibleBottom {
            follows = false
        }
    }

    /// He sent a message or went to the latest, so he wants to see what comes.
    public mutating func sent() {
        follows = true
        isHeld = false
    }
}
