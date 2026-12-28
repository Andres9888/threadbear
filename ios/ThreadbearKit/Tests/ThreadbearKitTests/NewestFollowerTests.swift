import Testing
@testable import ThreadbearKit

@Suite struct NewestFollowerTests {
    func place(_ bottom: Double, of height: Double = 5000, showing: Double = 700) -> NewestFollower.Place {
        .init(contentHeight: height, visibleHeight: showing, visibleBottom: bottom)
    }

    /// Mike, 24 Dec: "When I scroll up on mobile and a message comes in below
    /// it pulls me down to the bottom."
    @Test func scrollingUpStopsFollowingAndNewMessagesDontStartItAgain() {
        var f = NewestFollower()
        f.moved(from: place(5000), to: place(4900))
        #expect(!f.follows)
        f.moved(from: place(4900), to: place(4900, of: 5300))
        #expect(!f.follows)
        // Part of the way back down isn't back.
        f.moved(from: place(4900, of: 5300), to: place(5100, of: 5300))
        #expect(!f.follows)
    }

    @Test func backAtTheBottomOrSendingFollowsAgain() {
        var f = NewestFollower()
        f.moved(from: place(5000), to: place(4000))
        f.moved(from: place(4000), to: place(4980))
        #expect(f.follows)
        f.moved(from: place(4980), to: place(4000))
        #expect(!f.follows)
        f.sent()
        #expect(f.follows)
    }

    /// A finished turn folds into a line, and the list is now short enough
    /// that what shows is its end.
    @Test func aTurnFoldingDownToTheBottomFollowsAgain() {
        var f = NewestFollower()
        f.moved(from: place(5000), to: place(4800))
        #expect(!f.follows)
        f.moved(from: place(4800), to: place(3000, of: 3000))
        #expect(f.follows)
    }

    /// An iPhone's real numbers at the bottom of a long thread, then 100 points up.
    @Test func aSmallScrollUpFromBehindTheMessageBoxCounts() {
        func at(_ offset: Double) -> NewestFollower.Place { .init(contentHeight: 10045.7, visibleHeight: 691, offset: offset, topInset: 116) }
        var f = NewestFollower()
        f.moved(from: at(9237.7), to: at(9217.7))
        #expect(f.follows)
        f.moved(from: at(9217.7), to: at(9137.7))
        #expect(!f.follows)
    }

    /// Opening a thread goes from its top down to its bottom, a tall reply
    /// puts the bottom far below, and the keyboard covers it: nobody scrolled.
    @Test func onlyScrollingUpStopsIt() {
        var f = NewestFollower()
        f.moved(from: place(700), to: place(2000))
        #expect(f.follows)
        f.moved(from: place(5000), to: place(5000, of: 6500))
        #expect(f.follows)
        f.moved(from: place(5000), to: place(4700, showing: 400))
        #expect(f.follows)
        // The bounce at the bottom.
        f.moved(from: place(5080), to: place(5000))
        #expect(f.follows)
    }

    /// Opened at a message found in a search, further up than the end: what
    /// comes in doesn't move it until he scrolls down there himself.
    @Test func openedAtAMessageFurtherUpItStaysPut() {
        var f = NewestFollower()
        f.hold()
        f.moved(from: place(5000), to: place(3000))
        f.release()
        #expect(!f.follows && !f.isAtEnd)
        f.moved(from: place(3000), to: place(3000, of: 5300))
        #expect(!f.follows && !f.isAtEnd)
        f.moved(from: place(3000, of: 5300), to: place(5280, of: 5300))
        #expect(f.follows && f.isAtEnd)
        // The end is further off again, however that came about.
        f.moved(from: place(5280, of: 5300), to: place(5000, of: 5300))
        #expect(!f.follows && !f.isAtEnd)
    }

    /// And near the end, with it on screen, what comes in is followed, as in
    /// any thread. A tap or typing on the way there lets go just the same.
    @Test func openedAtAMessageWithTheEndOnScreenItFollows() {
        var f = NewestFollower()
        f.hold()
        #expect(!f.follows)
        f.moved(from: place(700), to: place(4980))
        #expect(!f.follows, "not before it's there")
        f.release()
        #expect(f.follows)
        // One he's scrolled away in isn't picked up again by letting go twice.
        f.moved(from: place(4980), to: place(4000))
        f.release()
        #expect(!f.follows)
    }

    /// Reading a turn as it folds, with more than a page after it still being
    /// read: what's left is short enough to show its bottom, and following
    /// that took the newest page and lost his place.
    @Test func theBottomIsNotTheEndWhileMoreIsComingUnderIt() {
        var f = NewestFollower()
        f.moved(from: place(5000), to: place(4000))
        f.hasMoreBelow = true
        f.moved(from: place(4000), to: place(3000, of: 3000))
        #expect(!f.follows && !f.isAtEnd)
        f.hold()
        f.moved(from: place(3000, of: 3000), to: place(2980, of: 3000))
        f.release()
        #expect(!f.follows && !f.isAtEnd)
        // Down to the bottom himself.
        f.moved(from: place(2980, of: 3000), to: place(3000, of: 3000))
        #expect(f.follows && f.isAtEnd)
    }
}
