import Foundation
import Testing
@testable import ThreadbearKit

@MainActor @Suite struct ThreadAskerTests {
    /// Its waits: each is over when `next` is called, on a clock that stands still.
    final class Waits: Sendable {
        private let (over, end) = AsyncStream.makeStream(of: Void.self)
        func next() { end.yield() }
        func wait() async { for await _ in over { return } }
    }

    func until(_ done: () -> Bool) async {
        for _ in 0..<200 where !done() { try? await Task.sleep(for: .milliseconds(10)) }
    }

    /// The clock that times the wait isn't the one that says when it is, and
    /// woken a hair early it neither asked nor waited again: "Searching
    /// messages" stayed up for good.
    @Test func wokenBeforeTheClockSaysItStillAsks() async {
        let waits = Waits(), start = Date(timeIntervalSince1970: 1_800_000_000)
        let asker = ThreadAsker(now: { start }, sleep: { _ in await waits.wait() })
        var sent: [String] = []
        asker.send = { sent.append($0); try await Task.sleep(for: .seconds(60)); return [] }
        asker.change { $0.want("icon", now: $1) }
        waits.next()
        await until { !sent.isEmpty }
        #expect(sent == ["icon"])
        // The same for the one with no answer in time.
        waits.next()
        await until { asker.ask.trouble != nil }
        #expect(asker.ask.trouble == .failed)
    }

    @Test func aSearchTypedOverIsGivenUp() async {
        let asker = ThreadAsker(sleep: { _ in })
        var sent = 0, given = 0
        asker.send = { _ in
            sent += 1
            do { try await Task.sleep(for: .seconds(60)) } catch { given += 1; throw error }
            return []
        }
        asker.change { $0.want("icon", now: $1) }
        await until { sent == 1 }
        asker.change { $0.want("", now: $1) }
        await until { given == 1 }
        #expect(given == 1 && asker.ask.wakeAt == nil)
    }
}
