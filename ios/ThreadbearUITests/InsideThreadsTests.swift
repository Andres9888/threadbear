import XCTest

/// Opening a thread at a message found in a search, with real scrolls and
/// taps, on the sample threads. Run by ios/scripts/ui-tests.sh.
final class InsideThreadsTests: XCTestCase {
    @MainActor private lazy var app = XCUIApplication()

    @MainActor private func open(_ args: String...) {
        continueAfterFailure = false
        app.launchArguments = ["-ThreadbearFake"] + args
        app.launch()
    }

    @MainActor private func button(_ name: String) -> XCUIElement { app.buttons[name].firstMatch }
    @MainActor private func text(_ words: String) -> XCUIElement { app.staticTexts[words].firstMatch }
    @MainActor private var found: XCUIElement { app.descendants(matching: .any)["The message you searched for"].firstMatch }

    /// A short drag, at an even pace, so it doesn't fling.
    @MainActor private func drag(from: Double, to: Double) {
        let at = { (y: Double) in self.app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)) }
        at(from).press(forDuration: 0.05, thenDragTo: at(to), withVelocity: 600, thenHoldForDuration: 0.1)
    }

    @MainActor func testScrollingWhileItLooksStopsIt() {
        // Too far back to be reached, so what it comes to says it went on.
        open("-ThreadbearVeryLong", "-ThreadbearSearch", "step 20 how", "-ThreadbearOpenFound")
        XCTAssertTrue(text("Finding the message").waitForExistence(timeout: 20))
        drag(from: 0.4, to: 0.6)
        XCTAssertTrue(text("Finding the message").waitForNonExistence(timeout: 2))
        XCTAssertFalse(text("This is further back").waitForExistence(timeout: 12))
        XCTAssertTrue(button("Go to latest").exists)
    }

    @MainActor func testGoToLatestShowsUntilTheEndIsOnScreen() {
        open("-ThreadbearHarbour", "-ThreadbearSearch", "lighthouse", "-ThreadbearOpenFound")
        let latest = button("Go to latest")
        XCTAssertTrue(latest.waitForExistence(timeout: 20))
        XCTAssertTrue(found.isHittable)
        latest.tap()
        XCTAssertTrue(latest.waitForNonExistence(timeout: 5))
        XCTAssertTrue(button("Archive").isHittable, "The done card is the end of it")
        // And again once he's scrolled off it, as it was opened at a message.
        drag(from: 0.35, to: 0.7)
        XCTAssertTrue(latest.waitForExistence(timeout: 3))
    }

    @MainActor func testTryAgainAfterAPageCouldntBeRead() {
        open("-ThreadbearLong", "-ThreadbearOlderFails", "-ThreadbearSearch", "step 20 how", "-ThreadbearOpenFound")
        let failed = text("Couldn't load that message")
        XCTAssertTrue(failed.waitForExistence(timeout: 30))
        drag(from: 0.4, to: 0.6)
        XCTAssertTrue(failed.exists, "It stays for its button")
        button("Try again").tap()
        XCTAssertTrue(failed.waitForExistence(timeout: 15))
        button("Close").tap()
        XCTAssertTrue(failed.waitForNonExistence(timeout: 2))
    }

    /// More than a page comes in: nothing on screen moves.
    @MainActor func testMessagesComingInDontMoveIt() {
        open("-ThreadbearHarbour", "-ThreadbearSearch", "lighthouse", "-ThreadbearOpenFound", "-ThreadbearPileUp", "14")
        XCTAssertTrue(button("Go to latest").waitForExistence(timeout: 12))
        let was = found.frame
        XCTAssertTrue(text("New message 1").waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(found.frame.minY, was.minY, accuracy: 1)
        XCTAssertTrue(button("Go to latest").exists)
    }

    /// Reading back through a turn at work as it finishes, with more than a
    /// page after it: the view goes to the line it folded into.
    @MainActor func testATurnFoldingAwayLeavesHimAtItsLine() {
        open("-ThreadbearLong", "-ThreadbearLongAtWork", "-ThreadbearOpen", "long", "-ThreadbearPileUp", "12")
        XCTAssertTrue(app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH 'Fitting runner 40.'")).firstMatch.waitForExistence(timeout: 8))
        drag(from: 0.3, to: 0.8)
        drag(from: 0.3, to: 0.8)
        XCTAssertTrue(text("New message 1").waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1)
        let lines = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Worked'"))
        XCTAssertTrue(lines.allElementsBoundByIndex.contains { $0.isHittable })
        XCTAssertFalse(text("New message 100").isHittable)
    }
}
