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

    @Test func moreThanThreePagesIsNotStartedOn() {
        let h = shown(921...1000)
        #expect(CatchUp(page(1601...1680)).next(for: h) == .page(before: 1601, wait: 0))
        #expect(CatchUp(page(1602...1681)).next(for: h) == .stop)
        // Shorter pages than asked for (big messages) count too.
        var c = CatchUp(page(1601...1680))
        c.take(page(1591...1600), before: 1601)
        #expect(c.next(for: h) == .stop)
    }
}
