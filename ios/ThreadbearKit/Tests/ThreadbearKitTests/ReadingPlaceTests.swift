import Foundation
import Testing
@testable import ThreadbearKit

@Suite struct ReadingPlaceTests {
    static let at = Date(timeIntervalSince1970: 1_800_000_000)
    /// A turn of three steps and its reply.
    let messages = [
        PhoneMessage(seq: 1, role: .user, text: "Do it", at: at),
        PhoneMessage(seq: 2, role: .assistant, text: "Looking", turn: "t", at: at + 1),
        PhoneMessage(seq: 3, role: .tool, text: "Read a.ts", turn: "t", at: at + 2),
        PhoneMessage(seq: 4, role: .assistant, text: "Now the tests", turn: "t", at: at + 60),
        PhoneMessage(seq: 5, role: .assistant, text: "All done", turn: "t", at: at + 90),
    ]
    var working: [ThreadItem] { Turns.fold(messages, busy: true) }
    var finished: [ThreadItem] { Turns.fold(messages, busy: false) }

    func tops(_ items: [ThreadItem], every height: Double) -> [Int: Double] {
        Dictionary(uniqueKeysWithValues: zip(items.map(\.id), stride(from: 0, to: 1e6, by: height)))
    }

    /// Reading a step as its turn finishes: to the line it folded into.
    @Test func aRowThatFoldsAwayIsTheLineItFoldedInto() {
        var place = ReadingPlace()
        place.note(working, tops: tops(working, every: 300), from: 550, showing: 700)
        // "Worked for" is second, and the read tool call was 50 down.
        #expect(place.target(finished, tops: tops(finished, every: 300), height: 5000, showing: 700) == 250)
    }

    /// Reading the reply as the steps above it fold: the row is the same one,
    /// so it was left where the page came to rest, far past what he was reading.
    @Test func rowsFoldingAboveLeaveTheReplyWhereItWas() {
        var place = ReadingPlace()
        place.note(working, tops: tops(working, every: 300), from: 1500, showing: 700)
        #expect(place.target(working, tops: tops(working, every: 300), height: 5000, showing: 700) == 1500)
        let now = tops(finished, every: 300)
        #expect(now[5] == 600)
        #expect(place.target(finished, tops: now, height: 5000, showing: 700) == 900, "300 into it, as before")
    }

    /// The thread came first and folded, then the messages from while the
    /// phone was away: too short to put it back between the two.
    @Test func hisPlaceOutlivesAMomentTooShortToKeepIt() {
        var place = ReadingPlace()
        place.note(working, tops: tops(working, every: 300), from: 1500, showing: 700)
        let now = tops(finished, every: 300)
        #expect(place.target(finished, tops: now, height: 1000, showing: 700) == 300)
        place.note(finished, tops: now, from: 300, showing: 700)
        #expect(place.target(finished, tops: now, height: 9000, showing: 700) == 900)
        place.forget()
        #expect(place.target(finished, tops: now, height: 9000, showing: 700) == nil)
    }
}
