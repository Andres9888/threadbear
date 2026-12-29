import XCTest

/// The model picker on a sample thread. Run by ios/scripts/ui-tests.sh.
final class ModelPickerTests: XCTestCase {
    /// Picks Low effort on a sample thread with no connection, and waits until it says that couldn't be sent.
    @MainActor private func pickWithNoConnection(_ app: XCUIApplication) {
        continueAfterFailure = false
        app.launchArguments = ["-ThreadbearFake", "-ThreadbearCutOff", "-ThreadbearOpen", "a3", "-ThreadbearOpenModelPicker", "-ThreadbearSlowSend", "60"]
        app.launch()
        let low = app.buttons["Low effort"].firstMatch
        XCTAssertTrue(low.waitForExistence(timeout: 20))
        low.tap()
        XCTAssertTrue(low.wait(for: \.isSelected, toEqual: true, timeout: 3))
        XCTAssertTrue(notes(app, "couldn't reach").firstMatch.waitForExistence(timeout: 30))
    }

    @MainActor private func notes(_ app: XCUIApplication, _ words: String) -> XCUIElementQuery {
        app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", words))
    }

    /// One of them can be seen: the thread's own is behind the picker.
    @MainActor private func see(_ notes: XCUIElementQuery, within timeout: TimeInterval) {
        let seen = expectation(for: NSPredicate { _, _ in MainActor.assumeIsolated { notes.allElementsBoundByIndex.contains { $0.isHittable } } }, evaluatedWith: nil)
        wait(for: [seen], timeout: timeout)
    }

    /// One that can't be sent is taken back, and the picker, still open, says
    /// why, in place of "Reconnecting…" for as long as an error shows.
    @MainActor func testAPickThatCouldntBeSentSaysSo() {
        let app = XCUIApplication()
        pickWithNoConnection(app)
        see(notes(app, "couldn't reach"), within: 4)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "picker-failed"
        shot.lifetime = .keepAlways
        add(shot)
        let low = app.buttons["Low effort"].firstMatch
        XCTAssertFalse(low.isSelected)
        XCTAssertTrue(low.isEnabled)
        see(notes(app, "Reconnecting"), within: 10)
        XCTAssertFalse(notes(app, "couldn't reach").firstMatch.exists)
    }

    /// Closing the picker leaves the note up on the thread for the rest of its time.
    @MainActor func testTheNoteOutlivesThePicker() {
        let app = XCUIApplication()
        pickWithNoConnection(app)
        let at = { (y: Double) in app.coordinate(withNormalizedOffset: CGVector(dx: 0.5, dy: y)) }
        at(0.245).press(forDuration: 0.05, thenDragTo: at(0.95), withVelocity: .fast, thenHoldForDuration: 0)
        XCTAssertTrue(app.buttons["Low effort"].firstMatch.waitForNonExistence(timeout: 3))
        let note = notes(app, "couldn't reach").firstMatch
        XCTAssertFalse(note.waitForNonExistence(timeout: 1))
        XCTAssertTrue(note.isHittable)
        XCTAssertTrue(note.waitForNonExistence(timeout: 10))
    }

    /// While a pick is being sent the rows are dimmed and take no other; then they do again.
    @MainActor func testAnotherPickWaitsForTheLastToBeSent() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ThreadbearFake", "-ThreadbearOpen", "a3", "-ThreadbearOpenModelPicker", "-ThreadbearSlowSend", "6"]
        app.launch()
        let low = app.buttons["Low effort"].firstMatch, max = app.buttons["Max effort"].firstMatch
        XCTAssertTrue(low.waitForExistence(timeout: 20))
        low.tap()
        max.tap()
        XCTAssertTrue(low.isSelected)
        XCTAssertFalse(max.isSelected)
        XCTAssertTrue(max.wait(for: \.isEnabled, toEqual: false, timeout: 3))
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "picker-sending"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertTrue(max.wait(for: \.isEnabled, toEqual: true, timeout: 10))
        max.tap()
        XCTAssertTrue(max.wait(for: \.isSelected, toEqual: true, timeout: 3))
    }
}
