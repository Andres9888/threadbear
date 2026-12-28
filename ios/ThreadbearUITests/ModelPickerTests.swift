import XCTest

/// The model picker on a sample thread. Run by ios/scripts/ui-tests.sh.
final class ModelPickerTests: XCTestCase {
    /// One that can't be sent is taken back, and the picker, still open, says why.
    @MainActor func testAPickThatCouldntBeSentSaysSo() {
        continueAfterFailure = false
        let app = XCUIApplication()
        app.launchArguments = ["-ThreadbearFake", "-ThreadbearOpen", "a3", "-ThreadbearOpenModelPicker", "-ThreadbearSlowSend", "60"]
        app.launch()
        let low = app.buttons["Low effort"].firstMatch
        XCTAssertTrue(low.waitForExistence(timeout: 20))
        low.tap()
        XCTAssertTrue(low.wait(for: \.isSelected, toEqual: true, timeout: 3))
        let why = app.staticTexts.matching(NSPredicate(format: "label CONTAINS %@", "couldn't reach"))
        XCTAssertTrue(why.firstMatch.waitForExistence(timeout: 30))
        // The thread's own says it too, behind the picker.
        let seen = expectation(for: NSPredicate { _, _ in MainActor.assumeIsolated { why.allElementsBoundByIndex.contains { $0.isHittable } } }, evaluatedWith: nil)
        wait(for: [seen], timeout: 4)
        let shot = XCTAttachment(screenshot: app.screenshot())
        shot.name = "picker-failed"
        shot.lifetime = .keepAlways
        add(shot)
        XCTAssertFalse(low.isSelected)
        XCTAssertTrue(low.isEnabled)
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
