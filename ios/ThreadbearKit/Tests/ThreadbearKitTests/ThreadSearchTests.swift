import Foundation
import Testing
@testable import ThreadbearKit

/// The website's rules for what a search shows and marks (sections.test.ts
/// and open-at.test.ts).
@Suite struct ThreadSearchTests {
    let now = Date(timeIntervalSince1970: 1_800_000_000)

    func thread(_ id: String, title: String? = nil, preview: String = "", keywords: String? = nil, project: String? = nil) -> PhoneThread {
        var t = PhoneThread(threadId: id, title: title ?? id, cwd: "/Users/me/dev/acme", preview: preview, lastActivityAt: now)
        t.keywords = keywords
        if let project { t.projects = [ProjectRef(id: "p", title: project)] }
        return t
    }

    func search(_ query: String, inbox: [PhoneThread] = [], archived: [PhoneThread] = [], found: [FoundThread] = [], unsettled: Set<String> = []) -> ThreadSearch {
        ThreadSearch(SearchQuery(query), sections: InboxSections(inbox: inbox), hibernating: [], archived: archived, found: found, unsettled: unsettled, now: now)
    }

    @Test func looksInTheNameIgnoringCaseAndAccentsOrForItsWordsApart() {
        let r = thread("r", title: "Fix the Café menu", preview: "Landed the change", project: "Lets Build It")
        for query in ["cafe", "  LANDED ", "build", "", "menu the caf", "menu!"] { #expect(SearchQuery(query).matches(r), "\(query)") }
        for query in ["acme", "nothing like it", "men the cafe"] { #expect(!SearchQuery(query).matches(r), "\(query)") }
        #expect(SearchQuery("acme").matches(thread("x")))
        #expect(SearchQuery("dentist").matches(thread("Wisdom tooth", keywords: "dentist appointment")))
    }

    @Test func foundByWhatWasSaidIsNeverThereASecondTimeOrInPlaceOfAName() {
        let hit = SearchHit(seq: 1, line: "the dentist")
        let named = thread("named", title: "Call the dentist"), friday = thread("friday"), tooth = thread("tooth", title: "Tooth, renamed")
        let some = thread("some")
        var gone = thread("gone")
        gone.archivedAt = now
        // The answer's own copy of a listed thread is from when it was asked.
        let found = [FoundThread(some), FoundThread(gone, hit: hit), FoundThread(named, hit: hit), FoundThread(thread("tooth"), hit: hit),
                     FoundThread(thread("deleted"), hit: hit), FoundThread(friday, hit: hit)]
        let s = search("dentist", inbox: [named, friday, tooth, some], archived: [gone], found: found, unsettled: ["deleted"])
        #expect(s.inside.map(\.thread.title) == ["gone", "Tooth, renamed", "friday", "some"], "best match first, those without a line last, one no longer here not at all")
        #expect(s.inbox.map(\.threadId) == ["named"] && s.archived.isEmpty, "and nothing found adds a row to the sections above")
    }

    @Test func thoseWithEveryWordComeFirstAndLeaveOutThoseWithNoLine() {
        let all = ["a", "b", "c", "d", "e"].map { thread("t-\($0)") }
        let lines = ["t-a": "a fix", "t-c": "Retry the upload, to fix it", "t-d": "retry it", "t-e": "fix: upload retrying"]
        func inside(_ query: String, _ said: [String]) -> [String] {
            search(query, inbox: all, found: all.map { t in
                FoundThread(t, hit: said.contains(t.threadId) ? SearchHit(seq: 1, line: lines[t.threadId]!) : nil)
            }).inside.map(\.thread.threadId)
        }
        #expect(inside("Fix upload retry", ["t-a", "t-c", "t-d", "t-e"]) == ["t-c", "t-e", "t-a", "t-d"], "each as the search had them")
        #expect(inside("Fix upload retry", ["t-a", "t-d"]) == ["t-a", "t-d", "t-b", "t-c", "t-e"], "no line has every word")
        #expect(inside("Fix upload retry", []) == ["t-a", "t-b", "t-c", "t-d", "t-e"], "an older backend gives no lines")
        #expect(inside("fix", ["t-a", "t-c"]) == ["t-a", "t-c", "t-b", "t-d", "t-e"], "one word: every line has it, so that says nothing")
    }

    /// They all went under Archived, whatever their state.
    @Test func whatTheSearchFoundGoesWhereItsOwnStatePutsIt() {
        func state(_ id: String, _ change: (inout PhoneThread) -> Void) -> PhoneThread {
            var t = thread(id, title: "Dentist \(id)")
            change(&t)
            return t
        }
        let found = [state("done") { $0.waitState = "done" },
                     state("gone") { $0.waitState = "archived"; $0.archivedAt = now },
                     state("running") { $0.waitState = "working"; $0.status = .running },
                     state("asleep") { $0.waitState = "hibernating"; $0.snoozedUntil = now + 60 },
                     state("starred") { $0.waitState = "hibernating"; $0.starredAt = now },
                     // From a runner that sends no state.
                     state("oldGone") { $0.archivedAt = now },
                     state("oldAsleep") { $0.snoozedUntilRestart = true }].map { FoundThread($0) }
        let loaded = thread("loaded", title: "Dentist loaded")
        let s = search("dentist", inbox: [loaded], found: found + [FoundThread(loaded)])
        #expect(s.inbox.map(\.threadId) == ["loaded", "done"], "after what was there, so nothing moves")
        #expect(s.running.map(\.threadId) == ["running"])
        #expect(s.hibernating.map(\.threadId) == ["asleep", "oldAsleep"])
        #expect(s.starred.map(\.threadId) == ["starred"])
        #expect(s.archived.map(\.threadId) == ["gone", "oldGone"])
        #expect(s.inside.isEmpty)
    }

    @Test func theWordsMarkedAreTheOnesTheSearchMatches() {
        func marked(_ text: String, _ query: String) -> [String] { SearchWords(query).spans(in: text).map { String(text[$0]) } }
        #expect(marked("The Walnut, walnuts and chestnut", "walnut") == ["Walnut", "walnuts"])
        #expect(marked("Settings set settings", "set settin") == ["Settings", "set", "settings"])
        #expect(marked("Café cafe", "cafe") == ["cafe"])
        #expect(marked("the cafe\u{301} menu", "cafe").map { Array($0.unicodeScalars) } == [Array("cafe\u{301}".unicodeScalars)], "an accent goes with its letter")
        #expect(marked("anything", " ,. ").isEmpty)
        #expect(marked("and walnuts, zebra", String(repeating: "and ", count: 15) + "wal zebra") == ["and", "walnuts"], "sixteen, the sixteenth the prefix")
    }

    @Test func aLineStartsNearItsFirstMarkedWord() {
        #expect(SearchWords("walnut").near("…to the timber yard and back before noon, with the walnuts") == "…before noon, with the walnuts")
        for line in ["Will the walnut offcuts do?", "orders/2026/timber-yard-and-everything-else/walnut.md", "No such word in it, though it is a long line"] {
            #expect(SearchWords("walnut").near(line) == line)
        }
    }

    @Test func aTitleIsMarkedWhereTheSearchFoundIt() {
        func marked(_ title: String, _ query: String) -> [String] { SearchQuery(query).spans(inTitle: title).map { String(title[$0]) } }
        #expect(marked("Draw the Lighthouse icon", "light") == ["Light"])
        #expect(marked("Draw the lighthouse icon", "house ic") == ["house ic"], "any part of it, as the row is found")
        #expect(marked("🌊 Le Café, le cafe\u{301}", "cafe") == ["Café", "cafe\u{301}"])
        #expect(marked("Icon for the lighthouse", "lighthouse icon") == ["Icon", "lighthouse"], "or its words apart")
        #expect(marked("Fix the Café menu", "menu cafe") == ["Café", "menu"], "with their accents")
        #expect(marked("Fix the cafe\u{301} menu", "menu caf") == ["cafe\u{301}", "menu"])
        #expect(marked("Friday", "dentist").isEmpty)
        #expect(marked("Friday", "").isEmpty)
    }

    /// A line this build can't read costs only the line, never the thread.
    @Test func anAnswerIsReadWithItsLines() throws {
        let row = String(decoding: try JSONEncoder().encode(thread("t")), as: UTF8.self).dropLast()
        func read(_ hit: String) throws -> FoundThread { try JSONDecoder().decode(FoundThread.self, from: Data("\(row)\(hit)}".utf8)) }
        let good = try read(#", "hit": {"seq": 7.0, "line": "the dentist", "who": "you", "at": "2026-12-01T00:00:00.000Z"}"#)
        #expect(good.hit == SearchHit(seq: 7, line: "the dentist", who: .you, at: ISODate.parse("2026-12-01T00:00:00Z")))
        #expect(try read(#", "hit": {"seq": 7, "line": "x", "who": "librarian"}"#).hit == SearchHit(seq: 7, line: "x"))
        for bad in ["", #", "hit": {"seq": 1e300, "line": "x"}"#, #", "hit": "no""#] {
            #expect(try read(bad) == FoundThread(good.thread))
        }
    }
}
