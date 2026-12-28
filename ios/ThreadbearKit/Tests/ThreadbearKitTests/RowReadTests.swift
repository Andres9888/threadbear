import Foundation
import Testing
@testable import ThreadbearKit

@Suite struct RowReadTests {
    /// Reading a tool call of a turn at work as it finishes and folds: the
    /// view goes to the line it folded into, not wherever the page comes to rest.
    @Test func aRowThatFoldsAwayIsFoundInTheLineItFoldedInto() throws {
        let at = Date(timeIntervalSince1970: 1_800_000_000)
        let messages = [
            PhoneMessage(seq: 1, role: .user, text: "Do it", at: at),
            PhoneMessage(seq: 2, role: .assistant, text: "Looking", turn: "t", at: at + 1),
            PhoneMessage(seq: 3, role: .tool, text: "Read a.ts", turn: "t", at: at + 2),
            PhoneMessage(seq: 4, role: .assistant, text: "Now the tests", turn: "t", at: at + 60),
            PhoneMessage(seq: 5, role: .assistant, text: "All done", turn: "t", at: at + 90),
        ]
        let before = Turns.fold(messages, busy: true), after = Turns.fold(messages, busy: false)
        let tops = Dictionary(uniqueKeysWithValues: zip(before.map(\.id), stride(from: 0.0, to: 5000, by: 300)))
        let read = try #require(RowRead(before.map(\.id), tops: tops, from: 550, showing: 700))
        #expect(read.seq == 3 && read.down == 50)
        #expect(!after.contains { $0.id == read.id })
        let row = try #require(after.first { $0.holds(read.seq) })
        guard case .worked = row else { Issue.record("not folded"); return }
        #expect(ThreadItem.seq(ofRow: row.id) == 2)
        #expect(read.target(row.id, top: 300) == 250)
    }

    @Test func aRowTallerThanTheScreenIsTheOneBeingRead() throws {
        let read = try #require(RowRead([1, 2], tops: [1: 0, 2: 4000], from: 1000, showing: 700))
        #expect(read.seq == 1 && read.down == -1000)
        #expect(read.target(1, top: 200) == 1200)
        #expect(read.target(-1, top: 200) == 200)
    }
}
