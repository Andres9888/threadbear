import Testing
@testable import ThreadbearKit

@Suite struct AskedScrollsTests {
    /// Asked for twice before the first was heard of: that one was taken for
    /// his, which stopped the app going there.
    @Test func everyOneAskedForIsTheApps() {
        var asked = AskedScrolls()
        asked.ask(1200)
        asked.ask(1350)
        let first = asked.reached(1200.4, height: 5000, showing: 700)
        let second = asked.reached(1350, height: 5000, showing: 700)
        let his = asked.reached(1500, height: 5000, showing: 700)
        #expect(first && second && !his)
    }

    @Test func pastTheEndIsTheEnd() {
        var asked = AskedScrolls()
        asked.ask(4600)
        let end = asked.reached(4300, height: 5000, showing: 700)
        #expect(end)
        let again = asked.reached(4300, height: 5000, showing: 700)
        #expect(!again, "once each")
        asked.ask(1000)
        asked.forget()
        let after = asked.reached(1000, height: 5000, showing: 700)
        #expect(!after)
    }
}
