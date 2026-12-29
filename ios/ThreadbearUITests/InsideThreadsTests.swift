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

    /// The status bar's scroll to the top, which has no finger on the list.
    @MainActor func testAStatusBarTapStopsItLooking() {
        open("-ThreadbearVeryLong", "-ThreadbearSearch", "step 20 how", "-ThreadbearOpenFound")
        XCTAssertTrue(text("Finding the message").waitForExistence(timeout: 20))
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.15, dy: 0.02)).tap()
        XCTAssertTrue(text("Finding the message").waitForNonExistence(timeout: 2))
        XCTAssertFalse(text("This is further back").waitForExistence(timeout: 12))
    }

    /// What each go read goes in above: at the end it stays there, and further
    /// up what's on screen doesn't move.
    @MainActor func testKeepLookingDoesntMoveWhatsOnScreen() {
        open("-ThreadbearVeryLong", "-ThreadbearSearch", "step 20 how", "-ThreadbearOpenFound")
        let further = text("This is further back")
        XCTAssertTrue(further.waitForExistence(timeout: 40))
        XCTAssertFalse(button("Go to latest").exists)
        XCTAssertTrue(button("Archive").isHittable, "Still at the end")
        drag(from: 0.4, to: 0.7)
        drag(from: 0.4, to: 0.7)
        XCTAssertTrue(button("Go to latest").waitForExistence(timeout: 5))
        let step = text("Step 599: how does this look?"), was = step.frame
        button("Keep looking").tap()
        XCTAssertTrue(further.waitForNonExistence(timeout: 5))
        XCTAssertTrue(further.waitForExistence(timeout: 40))
        XCTAssertEqual(step.frame.minY, was.minY, accuracy: 1)
    }

    /// A thread opened from the inbox, with the reply box tapped, and
    /// messages to come in.
    @MainActor private func openToReply() -> XCUIElement {
        open("-ThreadbearLong", "-ThreadbearOpen", "long", "-ThreadbearPileUp", "30")
        let box = app.textViews.firstMatch
        XCTAssertTrue(box.waitForExistence(timeout: 20))
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        return box
    }

    @MainActor private func putKeyboardAway() {
        app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: 0.3)).tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForNonExistence(timeout: 5))
    }

    /// A tap in the thread that opens nothing doesn't stop it following when
    /// the keyboard next comes up.
    @MainActor func testMessagesAreFollowedWithTheKeyboardUp() {
        let box = openToReply()
        putKeyboardAway()
        box.tap()
        XCTAssertTrue(app.keyboards.firstMatch.waitForExistence(timeout: 5))
        XCTAssertFalse(text("New message 100").exists)
        XCTAssertTrue(text("New message 100").waitForExistence(timeout: 40))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(text("New message 100").isHittable)
    }

    /// Scrolled up a little with the keyboard up, the end shows again once
    /// it's put away.
    @MainActor func testPuttingTheKeyboardAwayAtTheEndFollows() {
        _ = openToReply()
        drag(from: 0.25, to: 0.35)
        putKeyboardAway()
        XCTAssertFalse(text("New message 100").exists)
        XCTAssertTrue(text("New message 100").waitForExistence(timeout: 40))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertTrue(text("New message 100").isHittable)
    }

    @MainActor private func openAtWork() {
        open("-ThreadbearLong", "-ThreadbearLongAtWork", "-ThreadbearOpen", "long", "-ThreadbearPileUp", "30")
        XCTAssertTrue(line("Check 30:").waitForExistence(timeout: 20))
    }

    @MainActor private func line(_ start: String) -> XCUIElement {
        app.staticTexts.matching(NSPredicate(format: "label BEGINSWITH %@", start)).firstMatch
    }

    /// The turn's steps fold away above the reply he's reading, then more than
    /// a page comes in below it.
    @MainActor func testATurnFoldingAboveDoesntMoveIt() {
        openAtWork()
        drag(from: 0.3, to: 0.6)
        let reading = line("Check 20:"), was = reading.frame
        XCTAssertTrue(reading.isHittable)
        XCTAssertTrue(line("Fitting runner 40.").waitForNonExistence(timeout: 40))
        Thread.sleep(forTimeInterval: 0.7)
        XCTAssertEqual(reading.frame.minY, was.minY, accuracy: 1)
        XCTAssertTrue(text("New message 1").waitForExistence(timeout: 20))
        Thread.sleep(forTimeInterval: 1)
        XCTAssertEqual(reading.frame.minY, was.minY, accuracy: 1)
    }

    /// Reading the steps themselves as the turn finishes: the view goes to the
    /// line they folded into, and not to the end, which is on screen for a
    /// moment before the next page comes.
    @MainActor func testATurnFoldingAwayLeavesHimAtItsLine() {
        openAtWork()
        let step = line("Fitting runner 30.")
        for _ in 0..<8 where !step.isHittable { drag(from: 0.3, to: 0.8) }
        XCTAssertTrue(step.isHittable)
        XCTAssertTrue(text("New message 1").waitForExistence(timeout: 40))
        Thread.sleep(forTimeInterval: 1)
        let lines = app.descendants(matching: .any).matching(NSPredicate(format: "label BEGINSWITH 'Worked'"))
        XCTAssertTrue(lines.allElementsBoundByIndex.contains { $0.isHittable })
        XCTAssertFalse(text("New message 100").isHittable)
    }
}
