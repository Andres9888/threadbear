import Foundation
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
        f.goToEnd()
        #expect(f.follows)
    }

    /// Reading a turn at work as it finishes and folds: the list is now short
    /// enough to show its end, but he didn't go there. Following it, the next
    /// page of messages took his place away.
    @Test func gettingShorterDoesntFollow() {
        var f = NewestFollower()
        f.moved(from: place(5000), to: place(4000))
        f.moved(from: place(4000), to: place(3000, of: 3000))
        #expect(!f.follows && f.isAtEnd)
        f.moved(from: place(3000, of: 3000), to: place(3000, of: 5000))
        #expect(!f.follows && !f.isAtEnd)
        // And at the end by his own scroll, whose last step came with a change of size.
        f.moved(from: place(3000, of: 5000), to: place(5080, of: 5100))
        f.cameToRest()
        #expect(f.follows)
    }

    /// Opening a folded row at the end pushed the end off the screen: Go to
    /// latest showed, but the next message still pulled him down.
    @Test func openingSomethingAtTheEndStopsFollowingOnceTheEndIsOff() {
        var f = NewestFollower()
        f.tapped()
        f.moved(from: place(5000), to: place(5000, of: 5400))
        #expect(!f.follows && !f.isAtEnd)
    }

    /// A tap that opened nothing, as to put the keyboard away or Load earlier,
    /// stayed ready to stop following at whatever changed next.
    @Test func aTapThatOpensNothingLeavesItFollowing() {
        // The keyboard comes.
        var f = NewestFollower()
        f.tapped()
        f.moved(from: place(5000), to: place(4700, showing: 400))
        #expect(f.follows)
        // A card or a message comes.
        f = NewestFollower()
        f.tapped()
        f.contentCame()
        f.moved(from: place(5000), to: place(5000, of: 5400))
        #expect(f.follows)
        // Or anything else, some time after.
        f = NewestFollower()
        let then = Date(timeIntervalSince1970: 1_800_000_000)
        f.tapped(at: then)
        f.moved(from: place(5000), to: place(5000, of: 5400), at: then + 0.6)
        #expect(f.follows)
        // Or after what it did open, which still left the end in view.
        f = NewestFollower()
        f.tapped(at: then)
        f.moved(from: place(5000), to: place(5000, of: 5030), at: then + 0.1)
        f.moved(from: place(5000, of: 5030), to: place(5000, of: 5400), at: then + 0.2)
        #expect(f.follows)
    }

    /// Scrolled up a little with the keyboard up, then it's put away.
    @Test func theKeyboardGoingFollowsIfItShowsTheEnd() {
        var f = NewestFollower()
        f.moved(from: place(5000, showing: 400), to: place(4850, showing: 400))
        #expect(!f.follows)
        f.moved(from: place(4850, showing: 400), to: place(5150))
        #expect(f.follows && f.isAtEnd)
        // Not if the end's still further down.
        f = NewestFollower()
        f.moved(from: place(5000, showing: 400), to: place(4000, showing: 400))
        f.moved(from: place(4000, showing: 400), to: place(4300))
        #expect(!f.follows)
    }

    /// Anything that isn't the app's own move or a change of size is him: a
    /// status bar tap and a screen reader's scroll have no finger to go by.
    @Test func whoseScrollItWas() {
        var f = NewestFollower()
        let down = f.moved(from: place(4000), to: place(5000))
        #expect(down == .app, "following")
        let up = f.moved(from: place(5000), to: place(4980))
        #expect(up == .app && f.follows, "settling, with the end still in view")
        let away = f.moved(from: place(4980), to: place(3000))
        #expect(away == .him && !f.follows)
        // Already away from the end, either way.
        let on = f.moved(from: place(3000), to: place(3200))
        #expect(on == .him)
        let app = f.moved(from: place(3200), to: place(1000), byApp: true)
        #expect(app == .app)
        let resized = f.moved(from: place(1000), to: place(900, of: 4900))
        #expect(resized == .app)
        // Past the end of a thread that got shorter, then back to its end.
        let clamped = f.moved(from: place(3000, of: 2000), to: place(2000, of: 2000))
        #expect(clamped == .app && !f.follows)
    }

    /// A thread whose first page came as its screen slid in: the list went up
    /// 265 points and back, which ended finding the message.
    @Test func thrownUpAndBackIsntHim() {
        var f = NewestFollower()
        let up = f.moved(from: place(5000), to: place(4735), scrolling: false)
        #expect(up == .unsure && f.follows && !f.isAtEnd)
        let back = f.moved(from: place(4735), to: place(5000), scrolling: false)
        #expect(back == .app && f.follows)
        // A status bar tap: no scrolling is said of it either, but it goes on.
        let first = f.moved(from: place(5000), to: place(4000), scrolling: false)
        let second = f.moved(from: place(4000), to: place(3500), scrolling: false)
        #expect(first == .unsure && second == .him && !f.follows)
        f.goToEnd()
        // Away from the end already, a jump is his.
        f.moved(from: place(5000), to: place(3000))
        let jump = f.moved(from: place(3000), to: place(2000), scrolling: false)
        #expect(jump == .him)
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

    /// Opened at a message found in a search: it's followed from there only
    /// with the end on screen.
    @Test func openedAtAMessageItFollowsOnlyWithTheEndOnScreen() {
        var f = NewestFollower()
        f.leaveEnd()
        f.moved(from: place(5000), to: place(3000), byApp: true)
        f.arrived()
        #expect(!f.follows && !f.isAtEnd)
        f.moved(from: place(3000), to: place(4980))
        #expect(f.follows && f.isAtEnd)
        f.leaveEnd()
        f.moved(from: place(700), to: place(4980), byApp: true)
        #expect(!f.follows, "not before it's there")
        f.arrived()
        #expect(f.follows)
    }
}
