import Foundation
import Testing
@testable import ThreadbearKit

/// The headings over the Tasks list and the orders they give (TaskSort.swift).
struct TaskSortTests {
    private struct Shared: Decodable {
        struct Case: Decodable {
            let name: String
            let sort: String
            let menu: String
            let expect: [Int]
        }
        let projects: [[String]]
        let needsYou: Set<String>
        let tasks: [PhoneTask]
        let cases: [Case]
    }

    /// Every order, as the Mac and the website give it.
    @Test func theSharedCases() throws {
        // ios/ThreadbearKit/Tests/ThreadbearKitTests/ -> the repo.
        let repo = URL(fileURLWithPath: #filePath).deletingLastPathComponent().deletingLastPathComponent()
            .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()
        let shared = try JSONDecoder().decode(Shared.self, from: Data(contentsOf: repo.appendingPathComponent("shared/cases/task-table.json")))
        let all: [TaskView.Pair] = shared.tasks.map { ($0, ProjectTasks.status($0) { _ in nil }, shared.needsYou.contains($0.id)) }
        let projects = Dictionary(uniqueKeysWithValues: shared.projects.map { ($0[0], $0[1]) })
        #expect(Set(shared.cases.map(\.sort)) == Set(TaskSort.allCases.map(\.rawValue)))
        for c in shared.cases {
            let sort = try #require(TaskSort(rawValue: c.sort), "\(c.name)")
            let lines = TaskView.lines(all, all: all, show: TaskShow(), sort: sort, projects: projects)
            #expect(lines.map(\.task.number) == c.expect, "\(c.name)")
            #expect(sort.nearestShared.rawValue == c.menu, "\(c.name): menu")
        }
    }

    @Test func aTapSortsByAHeadingAndAnotherTurnsItRound() {
        #expect(TaskColumn.due.tapped(.added) == .due)
        #expect(TaskColumn.due.tapped(.due) == .dueReversed)
        #expect(TaskColumn.due.tapped(.dueReversed) == .due)
        #expect(TaskColumn.added.tapped(.added) == .oldest)
        for column in TaskColumn.allCases {
            #expect(column.sort.column == column && column.reversed.column == column)
            #expect(!column.sort.isReversed && column.reversed.isReversed)
            #expect(column.sort.pointsUp != column.reversed.pointsUp)
        }
        #expect(TaskSort.due.pointsUp && TaskSort.title.pointsUp && !TaskSort.priority.pointsUp && !TaskSort.added.pointsUp)
    }

    @Test func aViewsExactOrderIsReadFromBesideItsSort() {
        #expect(TaskSort.read(sort: "added", order: "titleReversed") == .titleReversed)
        #expect(TaskSort.read(sort: "due", order: "dueReversed") == .dueReversed)
        #expect(TaskSort.read(sort: "priority", order: "dueReversed") == .priority, "an order another sort left behind")
        #expect(TaskSort.read(sort: "due", order: nil) == .due)
        #expect(TaskSort.read(sort: "due", order: "sideways") == .due)
        #expect(TaskSort.read(sort: "title", order: nil) == nil, "no app writes that")
        #expect(TaskSort.read(sort: nil, order: "title") == nil)
    }

    @Test func aViewKeepsItsOrderWhenItsWrittenBack() throws {
        for text in [#"{"id":"v","name":"A","filter":{"all":[]},"sort":"added","order":"titleReversed"}"#,
                     #"{"id":"v","name":"A","filter":{"all":[]},"sort":"due","order":"titleReversed"}"#,
                     #"{"id":"v","name":"A","filter":{"all":[]},"sort":"due"}"#] {
            let view = try JSONDecoder().decode(SavedTaskView.self, from: Data(text.utf8))
            let back = try JSONDecoder().decode(JSONValue.self, from: JSONEncoder().encode(view))
            #expect(try back == JSONDecoder().decode(JSONValue.self, from: Data(text.utf8)))
        }
    }

    @Test func groupedByStatusASortByStatusKeepsItsOwnDirection() {
        let t = TaskViewTests()
        let tasks = [t.task(1, "next", list: "Up next"), t.task(2, "plain"), t.task(3, "later", list: "Backlog")]
        func titles(_ sort: TaskSort) -> [String] {
            TaskView.sections(t.view(tasks, TaskShow(), sort), group: .status, projects: [], sort: sort).flatMap { $0.lines.map(\.task.title) }
        }
        #expect(titles(.statusReversed) == Array(titles(.status).reversed()))
        #expect(titles(.titleReversed) == titles(.status), "any other sort is within each status")
    }

    @Test func aRowSaysWhatItsSortedByWhenNothingElseOnItDoes() {
        let t = TaskViewTests()
        var task = t.task(1, "one", hoursAgo: 50, changedHoursAgo: 0)
        #expect(TaskView.sortedNote(task, sort: .added, now: t.now) == "Added 2d ago")
        #expect(TaskView.sortedNote(task, sort: .changedReversed, now: t.now) == "Changed just now")
        #expect(TaskView.sortedNote(task, sort: .tags, now: t.now) == nil)
        #expect(TaskView.sortedNote(task, sort: .threads, now: t.now) == nil)
        task.tags = ["home", "garden"]
        task.threadIds = ["a"]
        #expect(TaskView.sortedNote(task, sort: .tagsReversed, now: t.now) == "home, garden")
        #expect(TaskView.sortedNote(task, sort: .threads, now: t.now) == "1 thread")
        #expect(TaskView.sortedNote(task, sort: .due, now: t.now) == nil)
    }
}
