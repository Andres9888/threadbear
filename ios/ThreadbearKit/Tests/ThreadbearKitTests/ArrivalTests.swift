import Testing
@testable import ThreadbearKit

@Suite struct ArrivalTests {
    @Test func whateverHeDoesEndsIt() {
        var a = Arrival()
        a.acted()
        #expect(a.note == nil)
        a.ended(.failed)
        a.reconnected()
        #expect(a.note == nil && a.starts == 0, "neither a late answer nor a connection brings it back")
    }

    /// The note stays for its button, but the connection coming back had it
    /// find the message again and pull the view off what he'd gone on to.
    @Test func afterAFailureHeHasSeenOnlyTryAgainStartsIt() {
        var a = Arrival()
        a.ended(.failed)
        a.acted()
        a.reconnected()
        #expect(a.note == .failed && a.starts == 0)
        a.again()
        #expect(a.isFinding && a.starts == 1)
        a.ended(.failed)
        a.reconnected()
        #expect(a.isFinding && a.starts == 2, "he's done nothing since asking")
    }

    @Test func closedItStaysClosed() {
        var a = Arrival()
        a.ended(.failed)
        a.close()
        a.reconnected()
        #expect(a.note == nil)
        // One it gave up on for being far back waits to be asked, connection or not.
        a = Arrival()
        a.ended(.further)
        a.reconnected()
        #expect(a.note == .further)
    }
}
