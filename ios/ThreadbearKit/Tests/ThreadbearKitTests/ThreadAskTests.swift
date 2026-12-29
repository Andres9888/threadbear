import Foundation
import Testing
@testable import ThreadbearKit

/// The website's rules for when phone:search is asked (search-once.test.ts).
@Suite struct ThreadAskTests {
    /// The driver, with a clock of its own.
    final class Phone {
        var ask = ThreadAsk()
        var asked: [ThreadAsk.Question] = []
        var now = Date(timeIntervalSince1970: 1_800_000_000)
        private var listed: Set<String> = []

        func want(_ text: String) { ask.want(text, now: now) }
        func lists(_ ids: String...) { listed = Set(ids); ask.lists(listed, now: now) }
        func connected(_ on: Bool) { ask.connected(on, now: now) }

        func pause(_ seconds: Double = ThreadAsk.pause) {
            let end = now + seconds
            while let at = ask.wakeAt, at <= end {
                now = max(now, at)
                if let question = ask.due(now: now) { asked.append(question) }
            }
            now = end
        }

        func answer(_ i: Int, _ ids: String..., archived: Set<String> = []) {
            ask.answered(asked[i], ids.map { id in
                FoundThread(PhoneThread(threadId: id, title: id, cwd: "~/x", preview: "", lastActivityAt: now, archivedAt: archived.contains(id) ? now : nil))
            }, now: now)
        }

        func fail(_ i: Int) { ask.failed(asked[i]) }

        /// The threads drawn from the answer itself, or nil while there's been none.
        var drawn: [String]? { ask.found?.map(\.thread.threadId).filter { !ask.unsettled.contains($0) && !listed.contains($0) } }
    }

    @Test func oneQuestionForEachSearchOnceTypingPauses() {
        let p = Phone()
        for text in ["d", "de", "den"] {
            p.want(text)
            p.pause(0.1)
        }
        #expect(p.asked.isEmpty)
        p.pause()
        // Drawn again with the same words, as each message coming in does.
        p.want("den")
        p.pause(5)
        #expect(p.asked.map(\.text) == ["den"])
        #expect(p.ask.asking && p.ask.trouble == nil)
    }

    @Test func aLateAnswerToAnOlderSearchIsDropped() {
        let p = Phone()
        p.want("dent")
        p.pause()
        p.want("dentist")
        p.answer(0, "old")
        #expect(p.drawn == nil)
        p.pause()
        p.answer(1, "new")
        #expect(p.drawn == ["new"] && !p.ask.asking)
        p.want("dentists")
        #expect(p.drawn == nil, "nor does an answer stay for words it wasn't to")
    }

    @Test func theSameWordsTypedAgainWhileAskedOnlyTheSecondAnswerCounts() {
        let p = Phone()
        p.want("dent")
        p.pause()
        p.want("denti")
        p.want("dent")
        p.answer(0, "old")
        #expect(p.drawn == nil)
        p.pause()
        p.answer(1, "new")
        #expect(p.drawn == ["new"])
    }

    @Test func clearedNothingIsAskedAndAnAnswerOnItsWayIsDropped() {
        let p = Phone()
        p.want("dentist")
        p.want("")
        p.pause()
        #expect(p.asked.isEmpty)
        p.want("dentist")
        p.pause()
        p.want("")
        p.answer(0, "late")
        #expect(p.drawn == nil && p.ask.wakeAt == nil)
    }

    @Test func aFoundThreadThatLeavesItsListWaitsForAFreshAnswer() {
        let p = Phone()
        p.lists("gone", "deleted", "other")
        p.want("dentist")
        p.pause()
        p.answer(0, "gone", "deleted", "said")
        #expect(p.drawn == ["said"], "the lists have the other two")
        // Archived and deleted together: one question, and the rest stay on screen.
        p.lists("deleted", "other")
        #expect(p.drawn == ["said"])
        p.lists("other")
        p.pause(1)
        #expect(p.asked.count == 1, "not within two seconds of the last")
        p.pause(1)
        #expect(p.asked.count == 2)
        #expect(p.drawn == ["said"] && p.ask.asking)
        p.answer(1, "gone", "said", archived: ["gone"])
        #expect(p.drawn == ["gone", "said"])
        #expect(p.ask.found?.first?.thread.archivedAt != nil)
        p.pause(60)
        #expect(p.asked.count == 2, "and no more")
        p.lists()
        p.pause(60)
        #expect(p.asked.count == 2, "nor for a thread that was never found")
    }

    @Test func aListKeptFromAnEarlierSearchCostsOneMoreQuestionNeverTheThread() {
        let p = Phone()
        // It still has a thread that has since gone past the newest hundred,
        // and is only brought up to date after the answer.
        p.lists("old", "new")
        p.want("dentist")
        p.pause()
        p.answer(0, "old")
        p.lists("new")
        p.pause(2)
        p.answer(1, "old")
        #expect(p.drawn == ["old"])
        // Or while the question is out, when the answer may be from before.
        p.lists("old", "new")
        p.want("dentists")
        p.pause()
        p.lists("new")
        p.answer(2, "old")
        #expect(p.drawn == [])
        p.pause(2)
        p.answer(3, "old")
        #expect(p.drawn == ["old"])
        // Or before it's asked: no more than the one.
        p.lists("old", "new")
        p.want("dentist")
        p.lists("new")
        p.pause()
        p.answer(4, "old")
        #expect(p.drawn == ["old"])
        p.pause(60)
        #expect(p.asked.count == 5)
    }

    @Test func aThreadComingAndGoingIsAskedAboutEveryTwoSecondsAtMost() {
        let p = Phone()
        p.want("dentist")
        p.pause()
        p.answer(0, "t")
        for i in 0..<100 {
            if i.isMultiple(of: 2) { p.lists("t") } else { p.lists() }
            p.pause(0.1)
            if p.asked.count > 1 { p.answer(p.asked.count - 1, "t") }
        }
        #expect((4...6).contains(p.asked.count))
    }

    @Test func offlineItSaysSoAndAsksOnceTheConnectionIsBack() {
        let p = Phone()
        p.connected(false)
        p.want("dentist")
        p.pause(1.999)
        #expect(p.ask.trouble == nil && p.ask.asking, "it may only be connecting")
        p.pause(0.001)
        #expect(p.ask.trouble == .offline)
        p.pause(60)
        #expect(p.asked.isEmpty)
        p.connected(true)
        #expect(p.ask.trouble == nil && p.ask.asking)
        p.pause()
        // Lost again with the question out: its answer may never come.
        p.connected(false)
        p.pause(1)
        p.connected(true)
        p.pause(2)
        #expect(p.ask.trouble == nil, "a blip is not offline")
        #expect(p.asked.count == 2)
        p.answer(1, "said")
        #expect(p.drawn == ["said"] && p.ask.trouble == nil && !p.ask.asking)
        // An answer already here is still the answer.
        p.connected(false)
        #expect(p.drawn == ["said"] && p.ask.trouble == nil)
        p.connected(true)
        p.pause(60)
        #expect(p.asked.count == 2)
    }

    @Test func noAnswerInTenSecondsOrAnErrorSaysItCouldntAndALateAnswerStillCounts() {
        let p = Phone()
        p.want("dentist")
        p.pause()
        p.pause(9.999)
        #expect(p.ask.trouble == nil)
        p.pause(0.001)
        #expect(p.ask.trouble == .failed)
        p.answer(0, "said")
        #expect(p.drawn == ["said"] && p.ask.trouble == nil)
        p.want("dentists")
        p.pause()
        p.fail(1)
        #expect(p.ask.trouble == .failed)
        p.pause(60)
        #expect(p.asked.count == 2)
        p.connected(false)
        p.connected(true)
        p.pause()
        p.answer(2, "said")
        #expect(p.drawn == ["said"] && p.ask.trouble == nil)
    }

    @Test func aLateAnswerCancelsTheRetryAndARetryTakesTheErrorAway() {
        let p = Phone()
        p.lists("a", "b")
        p.want("dentist")
        p.pause()
        p.answer(0, "a", "b")
        p.lists("b")
        p.pause(2)
        p.pause(10)
        #expect(p.ask.trouble == .failed)
        p.lists()
        p.answer(1, "said")
        p.pause(60)
        #expect(p.asked.count == 2 && !p.ask.asking)
        p.lists("a", "b")
        p.want("dentists")
        p.pause()
        p.answer(2, "a", "b")
        p.lists("b")
        p.pause(2)
        p.fail(3)
        #expect(p.ask.trouble == .failed)
        p.lists()
        p.pause(2)
        #expect(p.asked.count == 5 && p.ask.trouble == nil)
    }

    /// Coming back from the background the phone starts a new client, which
    /// never hears the answer to what the old one asked.
    @Test func aNewClientAsksAgainWhatTheOldOneWasWaitingFor() {
        let p = Phone()
        p.want("dentist")
        p.pause()
        p.ask.reconnected(now: p.now)
        p.pause(2)
        p.answer(0, "old")
        #expect(p.drawn == nil)
        p.answer(1, "said")
        #expect(p.drawn == ["said"])
        p.ask.reconnected(now: p.now)
        p.pause(60)
        #expect(p.asked.count == 2, "an answer already here is still the answer")
    }
}
