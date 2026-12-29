import Foundation
import Testing
@testable import ThreadbearKit

@Suite struct CatchUpTests {
    func page(_ seqs: ClosedRange<Int>, hasMore: Bool = true) -> MessagePage {
        MessagePage(messages: seqs.map { PhoneMessage(seq: $0, role: .assistant, text: "m\($0)", at: .now) }, hasMore: hasMore, images: [])
    }

    func shown(_ seqs: ClosedRange<Int>) -> MessageHistory {
        var h = MessageHistory()
        h.takeLive(page(seqs))
        return h
    }

    @Test func itReadsBackUntilItMeetsWhatsShown() {
        let h = shown(921...1000)
        var c = CatchUp(page(1301...1380))
        #expect(c.next(for: h) == .page(before: 1301, wait: 0))
        c.take(page(1101...1300), before: 1301)
        #expect(c.next(for: h) == .page(before: 1101, wait: 0))
        c.take(page(901...1100), before: 1101)
        #expect(c.next(for: h) == .meets)
    }

    /// It asked again every three seconds for as long as the thread was open.
    @Test func aPageThatKeepsFailingIsGivenUp() {
        let h = shown(921...1000)
        var c = CatchUp(page(1301...1380)), waits: [Double] = []
        for _ in 0..<50 {
            guard case let .page(_, wait) = c.next(for: h) else { break }
            waits.append(wait)
            c.failed()
        }
        #expect(waits == [0, 2, 6, 15])
        #expect(c.next(for: h) == .stop)
        c.reconnected()
        #expect(c.next(for: h) == .page(before: 1301, wait: 0))
    }

    @Test func itStopsAfterThreePages() {
        let h = shown(1...80)
        var c = CatchUp(page(5001...5080)), before = 5001
        for _ in 0..<3 {
            #expect(c.next(for: h) == .page(before: before, wait: 0))
            // One for a page that has gone since isn't used, and doesn't count.
            c.take(page(9000...9010), before: 9011)
            c.take(page(before - 200...before - 1), before: before)
            before -= 200
        }
        #expect(c.next(for: h) == .stop)
    }

    /// Numbers are the runner's events, most of which aren't messages here:
    /// 3,000 of them can be one page.
    @Test func aBigGapInTheNumbersMayBeFewMessages() {
        let h = shown(1...80)
        var c = CatchUp(page(3001...3080))
        #expect(c.next(for: h) == .page(before: 3001, wait: 0))
        c.take(MessagePage(messages: page(1...80).messages + stride(from: 100, to: 3000, by: 30).map { PhoneMessage(seq: $0, role: .assistant, text: "m", at: .now) }, hasMore: false), before: 3001)
        #expect(c.next(for: h) == .meets)
    }
}
