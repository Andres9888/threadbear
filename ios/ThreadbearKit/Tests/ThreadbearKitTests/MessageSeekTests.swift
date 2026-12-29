import Foundation
import Testing
@testable import ThreadbearKit

/// The website's rules for reading back to a message (open-at.test.ts).
@Suite struct MessageSeekTests {
    let t0 = Date(timeIntervalSince1970: 1_800_000_000)

    func page(_ all: [Int], limit: Int, before: Int = .max) -> MessagePage {
        let older = all.filter { $0 < before }
        return MessagePage(messages: older.suffix(limit).map { PhoneMessage(seq: $0, role: .assistant, text: "m\($0)", at: t0) }, hasMore: older.count > limit)
    }

    /// Reads back until there's nothing more to do. `arriving`: messages that
    /// come in while each page is on its way.
    func find(_ messages: [Int], _ seq: Int, arriving: Int = 0) -> (next: MessageSeek.Next, pages: Int, seek: MessageSeek, history: MessageHistory) {
        var all = messages, seek = MessageSeek(seq: seq), history = MessageHistory(), pages = 0
        history.takeLive(page(all, limit: 30))
        while case let .page(before) = seek.next(in: history) {
            pages += 1
            let older = page(all, limit: 200, before: before)
            for _ in 0..<arriving { all.append(all.last! + 1) }
            if arriving > 0 { history.takeLive(page(all, limit: 30)) }
            seek.take(older, before: before)
        }
        return (seek.next(in: history), pages, seek, history)
    }

    @Test func pagesBackUntilItsThereWithNoGapAndNothingTwice() {
        var (next, pages, seek, history) = find(Array(1...900), 400, arriving: 3)
        #expect(next == .found && pages == 3)
        #expect(history.firstSeq == 871, "nothing goes into the thread until it's found")
        let placed = seek.place(in: &history)
        #expect(placed)
        #expect(history.messages.map(\.seq) == Array(history.firstSeq!...909))
        #expect(find(Array(1...900), 880).pages == 0, "one already here is asked nothing")
    }

    @Test func stopsAfterThreePagesAndReadsThreeMoreWhenAsked() {
        var (next, pages, seek, history) = find(Array(1...5000), 10)
        #expect(next == .further && pages == 3)
        seek.goOn()
        for before in [4371, 4171, 3971] {
            #expect(seek.next(in: history) == .page(before: before), "from where it got to")
            seek.take(page(Array(1...5000), limit: 200, before: before), before: before)
        }
        #expect(seek.next(in: history) == .further)
        // Each go's pages go in as it stops, and the next goes on from there.
        let placed = seek.place(in: &history)
        #expect(placed && history.firstSeq == 3771)
        seek.goOn()
        #expect(seek.next(in: history) == .page(before: 3771))
        history.takeLive(page(Array(1...9000), limit: 30))
        #expect(seek.next(in: history) == .page(before: 8971), "or from the newest, when the thread started again there")
    }

    @Test func oneThatIsntThereAnyMoreIsGoneWithoutReadingPastWhereItWas() {
        let without = find((1...900).filter { $0 != 700 }, 700)
        #expect(without.next == .gone && without.pages == 1)
        #expect(find(Array(400...900), 10).next == .gone, "older than the thread keeps")
        #expect(find(Array(1...20), 99).next == .gone)
        #expect(find([], 1).next == .gone)
    }
}
