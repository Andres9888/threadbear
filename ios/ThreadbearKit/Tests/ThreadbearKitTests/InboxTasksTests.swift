import Foundation
import Testing
@testable import ThreadbearKit

/// Tasks in the Inbox, against the cases the desktop app and the website run too.
@Suite struct InboxTasksTests {
    struct Cases: Decodable {
        struct Finished: Decodable { var taskId: String; var threadId: String }
        struct Case: Decodable {
            var name: String
            var views: [SavedTaskView]
            var tasks: [PhoneTask]
            var inbox: [String]?
            var finished: [Finished]?
            var expect: [String]
            var held: [String: String]?
        }
        var now: String
        var cases: [Case]
    }

    @Test func theSharedCases() throws {
        // ios/ThreadbearKit/Tests/ThreadbearKitTests/ -> the repo.
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let url = repo.appendingPathComponent("shared/cases/inbox-tasks.json")
        let file = try JSONDecoder().decode(Cases.self, from: Data(contentsOf: url))
        let now = try #require(ISODate.parse(file.now))
        #expect(file.cases.count >= 18)
        for c in file.cases {
            let tasks = c.tasks.map { t -> TaskView.Pair in (t, ProjectTasks.status(t) { _ in nil }, ProjectTasks.needsYou(t) { _ in nil }) }
            let finished = Dictionary((c.finished ?? []).map { ($0.taskId, $0.threadId) }, uniquingKeysWith: { first, _ in first })
            let got = InboxTasks.list(views: c.views, tasks: tasks, finished: finished, inbox: Set(c.inbox ?? []), now: now,
                                      timeZone: try #require(TimeZone(secondsFromGMT: 0)))
            #expect(got.tasks.map(\.task.id) == c.expect, "\(c.name)")
            if let held = c.held { #expect(got.held.mapValues(\.task.id) == held, "\(c.name)") }
        }
    }

    /// The row's tag says the date that put the task there, a parent's too.
    @Test func aHeldTaskHasItsParentsDueDay() throws {
        let views = SavedTaskView.listViews(.array([.object(["id": .string("a"), "name": .string("A"), "filter": .object(["all": .array([])]), "inbox": .bool(true)])]))
        let json = #"[{"id":"top","number":1,"projectId":"p","type":"task","title":"t","state":"todo","threadIds":[],"order":1,"rev":1,"due":"2026-12-22"},{"id":"child","number":2,"projectId":"p","type":"task","title":"t","state":"todo","threadIds":["t"],"order":2,"rev":1,"parentId":"top"}]"#
        let tasks = try JSONDecoder().decode([PhoneTask].self, from: Data(json.utf8)).map { t -> TaskView.Pair in (t, .todo, false) }
        let got = InboxTasks.list(views: views, tasks: tasks, finished: [:], inbox: ["t"], now: try #require(ISODate.parse("2026-12-23T03:00:00Z")))
        #expect(got.held["t"]?.task.id == "child")
        #expect(got.held["t"]?.due == TaskDay(year: 2026, month: 12, day: 22))
    }

    /// A due time goes by the day its row says, the phone's own.
    @Test func aDueTimeGoesByTheLocalDay() throws {
        func task(_ number: Int, _ due: String) throws -> TaskView.Pair {
            let json = #"{"id":"\#(number)","number":\#(number),"projectId":"p","type":"task","title":"t","state":"todo","threadIds":[],"order":1,"rev":1,"due":"\#(due)"}"#
            return (try JSONDecoder().decode(PhoneTask.self, from: Data(json.utf8)), .todo, false)
        }
        let views = SavedTaskView.listViews(.array([.object(["id": .string("a"), "name": .string("A"), "filter": .object(["all": .array([])]), "inbox": .bool(true)])]))
        // 23:00 UTC on the 23rd is the 24th in Perth, after a plain 23rd with a higher number.
        let tasks = [try task(1, "2026-12-23T23:00:00Z"), try task(2, "2026-12-23")]
        let now = try #require(ISODate.parse("2026-12-23T03:00:00Z"))
        func order(_ zone: String) throws -> [Int] {
            InboxTasks.list(views: views, tasks: tasks, finished: [:], inbox: [], now: now, timeZone: try #require(TimeZone(identifier: zone))).tasks.map(\.task.number)
        }
        #expect(try order("UTC") == [1, 2])
        #expect(try order("Australia/Perth") == [2, 1])
    }

    @Test func thereIsNoThirtiethOfFebruary() {
        #expect(TaskDay(text: "2027-02-30") == nil)
        #expect(TaskDay(text: "2028-02-29") != nil)
        #expect(TaskDay(text: "2027-02-29") == nil)
    }

    @Test func oneMoreThanFitsIsJustShown() {
        #expect(InboxTasks.countShown(6, all: false) == (6, 0))
        #expect(InboxTasks.countShown(9, all: false) == (5, 4))
        #expect(InboxTasks.countShown(9, all: true) == (9, 0))
    }

    /// The phone saves the views back to its own storage: the tick has to survive.
    @Test func theTickSurvivesSaving() throws {
        let views = SavedTaskView.listViews(.array([.object(["id": .string("a"), "name": .string("A"), "inbox": .bool(true)]), .object(["id": .string("b"), "name": .string("B")])]))
        let back = try JSONDecoder().decode([SavedTaskView].self, from: JSONEncoder().encode(views))
        #expect(back.map(\.showsInInbox) == [true, false])
    }
}
