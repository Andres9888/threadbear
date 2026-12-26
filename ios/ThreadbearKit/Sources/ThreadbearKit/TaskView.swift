import Foundation

// The Tasks page's one list, as the Mac's Tasks page has it
// (desktop/core/src/task_view.rs, and web/src/task-view.ts for the website):
// which tasks show, in what order, under which headings, and how subtasks
// fold under their parent. Newest added first with no headings until the
// sort or group menu says otherwise.
// The orders are TaskSort.swift's.

public enum TaskGroup: String, CaseIterable, Sendable {
    case none, status, project, priority

    public var title: String {
        switch self {
        case .none: "No grouping"
        case .status: "Status"
        case .project: "Project"
        case .priority: "Priority"
        }
    }

    public var symbol: String {
        switch self {
        case .none: "list.bullet"
        case .status: "checklist"
        case .project: "folder"
        case .priority: "flag"
        }
    }
}

/// The filter menu's switches.
public struct TaskShow: Equatable, Sendable {
    /// Done and dropped tasks.
    public var closed = false
    /// Subtasks as rows of their own, not counted on their parent's row.
    public var subtaskRows = false
    /// Tasks an agent or the librarian added.
    public var agentAdded = true
    public init(closed: Bool = false, subtaskRows: Bool = false, agentAdded: Bool = true) {
        self.closed = closed
        self.subtaskRows = subtaskRows
        self.agentAdded = agentAdded
    }
}

/// One row of the list. `subtasks`: the ones folded into it, done of total.
public struct TaskLine: Hashable, Sendable {
    public var task: PhoneTask
    public var status: TaskStatus
    public var needsYou: Bool
    public var subtasks: (done: Int, total: Int)?

    public static func == (a: Self, b: Self) -> Bool {
        a.task == b.task && a.status == b.status && a.needsYou == b.needsYou && a.subtasks?.done == b.subtasks?.done && a.subtasks?.total == b.subtasks?.total
    }

    public func hash(into h: inout Hasher) {
        h.combine(task)
        h.combine(status)
        h.combine(needsYou)
    }
}

/// The rows under one heading. `title` is empty when nothing is grouped.
public struct TaskSection: Identifiable, Sendable {
    public var key: String
    public var title: String
    public var lines: [TaskLine]
    public var id: String { key }
}

/// A row once the folds are applied (`TaskView.rows`).
public enum TaskViewRow: Identifiable, Sendable {
    /// `open`: whether its subtasks are unfolded, nil with none to unfold.
    /// `quiet`: one of the quiet subtasks, shown dim.
    case task(TaskLine, depth: Int, open: Bool?, quiet: Bool)
    /// The subtasks of `parent` nobody has touched for two weeks, as one dim line.
    case quiet(parent: PhoneTask, count: Int, depth: Int, open: Bool)

    public var id: String {
        switch self {
        case let .task(line, depth, _, _): "\(depth):\(line.task.id)"
        case let .quiet(parent, _, depth, _): "\(depth):quiet:\(parent.id)"
        }
    }
}

public struct TaskCounts: Equatable, Sendable {
    public var open = 0
    public var needsYou = 0
    public var addedThisWeek = 0
}

public enum TaskView {
    public typealias Pair = (task: PhoneTask, status: TaskStatus, needsYou: Bool)

    static let week: TimeInterval = 7 * 86_400
    /// How long an agent's subtask goes untouched before it sinks into its
    /// parent's one quiet line.
    static let quietAfter: TimeInterval = 2 * week
    /// Deeper than this nothing unfolds, should tasks ever nest in a ring.
    static let depthMax = 12

    /// What `unfolded` holds for a task's quiet line (the task's own id opens its subtasks).
    public static func quietKey(_ taskId: String) -> String { "quiet:\(taskId)" }

    static func date(_ iso: String?) -> Date? {
        iso.flatMap(ISODate.parse)
    }

    /// When it was added. A task from before the runner stamped that falls
    /// back to its last change, so it still has a place in the order.
    public static func added(_ t: PhoneTask) -> Date? { date(t.createdAt) ?? date(t.updatedAt) }
    static func changed(_ t: PhoneTask) -> Date? { date(t.updatedAt) ?? added(t) }

    /// Urgent first and no priority last, as Linear has it.
    static let priorityTitles = ["Urgent", "High", "Medium", "Low", "No priority"]
    static func priorityRank(_ p: String?) -> Int {
        switch p {
        case "urgent": 0
        case "high": 1
        case "medium": 2
        case "low": 3
        case nil: 4
        default: 2
        }
    }

    private static func newestFirst(_ a: PhoneTask, _ b: PhoneTask) -> Bool {
        let x = added(a) ?? .distantPast
        let y = added(b) ?? .distantPast
        if x != y { return x > y }
        if a.number != b.number { return a.number > b.number }
        return a.id < b.id
    }

    /// A line's place in a column, smaller first on the heading's first tap;
    /// nil when it has nothing there. As the row shows it, so the order is the
    /// one on screen.
    private enum SortKey: Comparable {
        case number(Double)
        case text(String)
    }

    private static func sortKey(_ line: TaskLine, _ column: TaskColumn, projects: [String: String]) -> SortKey? {
        func text(_ s: String?) -> SortKey? { s.flatMap { $0.isEmpty ? nil : .text($0.lowercased()) } }
        func newest(_ date: Date?) -> SortKey { .number(-(date ?? .distantPast).timeIntervalSinceReferenceDate) }
        let t = line.task
        switch column {
        case .title: return text(t.title)
        case .priority: return t.priority.map { .number(Double(priorityRank($0))) }
        // Needs you is what the row shows for one that does, so it leads.
        case .status: return .number(line.needsYou ? -1 : Double(statusOrder.firstIndex(of: line.status) ?? statusOrder.count))
        case .tags: return text(t.tags?.joined(separator: " "))
        case .project: return text(memberships(t).first.map { projects[$0] ?? $0 })
        // Dates are ISO, so they order as text.
        case .due: return text(t.due)
        case .threads: return t.threadIds.isEmpty ? nil : .number(-Double(t.threadIds.count))
        case .added: return newest(added(t))
        case .changed: return newest(changed(t))
        }
    }

    private static let statusOrder = TaskStatusGroup.listOrder.flatMap(\.statuses)

    /// The lines in order: ties newest added first, and a line with nothing in
    /// the column last, whichever way the column goes.
    static func sorted(_ lines: [TaskLine], by sort: TaskSort, projects: [String: String]) -> [TaskLine] {
        switch sort {
        case .added: return lines.sorted { newestFirst($0.task, $1.task) }
        case .oldest: return lines.sorted { newestFirst($1.task, $0.task) }
        default: break
        }
        // Each key made once, not again for every comparison.
        return lines.map { (line: $0, key: sortKey($0, sort.column, projects: projects)) }
            .sorted { a, b in
                switch (a.key, b.key) {
                case let (x?, y?): x != y ? (x < y) != sort.isReversed : newestFirst(a.line.task, b.line.task)
                case (.some, nil): true
                case (nil, .some): false
                case (nil, nil): newestFirst(a.line.task, b.line.task)
                }
            }
            .map(\.line)
    }

    public static func memberships(_ t: PhoneTask) -> [String] {
        t.projectIds ?? (t.projectId == "unfiled" ? [] : [t.projectId])
    }

    private static func isChild(_ child: PhoneTask, of parent: PhoneTask) -> Bool {
        child.projectId == parent.projectId && child.parentId == parent.id
    }

    /// A task's subtasks as its row counts them: how many are done, of how
    /// many that weren't dropped.
    static func folded(_ task: PhoneTask, _ all: [Pair]) -> (done: Int, total: Int)? {
        var done = 0
        var total = 0
        for (kid, status, _) in all where isChild(kid, of: task) && status != .dropped {
            total += 1
            if status == .done { done += 1 }
        }
        return total > 0 ? (done, total) : nil
    }

    /// An agent's subtask that is open, isn't waiting on the user or being
    /// worked on, has nothing open under it, and nobody has touched for two weeks.
    static func isQuiet(_ pair: Pair, _ all: [Pair], now: Date) -> Bool {
        let (task, status, needsYou) = pair
        guard let by = task.by, by != "you", !needsYou, status.group == .toDo || status == .waiting,
              let changed = changed(task), now.timeIntervalSince(changed) > quietAfter else { return false }
        return !all.contains { isChild($0.task, of: task) && !$0.status.isClosed }
    }

    /// The list's rows in order. `matching` is what the sheet's filter lets
    /// through and `all` is every task, so a folded parent counts subtasks the
    /// switches hide. A subtask that needs you keeps its own row: folded
    /// away, nothing on the sheet would say so. `projects` gives each
    /// project's name by id, for the order by project.
    public static func lines(_ matching: [Pair], all: [Pair], show: TaskShow, sort: TaskSort, projects: [String: String] = [:]) -> [TaskLine] {
        let visible = matching.filter { (show.closed || !$0.status.isClosed) && (show.agentAdded || $0.task.by == nil || $0.task.by == "you") }
        let shown = Set(visible.map { "\($0.task.projectId)\n\($0.task.id)" })
        let lines = visible
            .filter { pair in
                show.subtaskRows || pair.needsYou
                    || pair.task.parentId.map { !shown.contains("\(pair.task.projectId)\n\($0)") } ?? true
            }
            .map { TaskLine(task: $0.task, status: $0.status, needsYou: $0.needsYou, subtasks: show.subtaskRows ? nil : folded($0.task, all)) }
        return sorted(lines, by: sort, projects: projects)
    }

    /// The lines under their headings. `projects` gives each project's name,
    /// in the order the headings take; a task in two projects shows under both.
    /// By status is a heading per group, its rows by status inside it, but for
    /// a sort by status, which already has them the way it was asked for.
    public static func sections(_ lines: [TaskLine], group: TaskGroup, projects: [(id: String, title: String)], sort: TaskSort = .added) -> [TaskSection] {
        var out: [TaskSection]
        switch group {
        case .none:
            return [TaskSection(key: "", title: "", lines: lines)]
        case .status:
            out = TaskStatusGroup.listOrder.map { group in
                TaskSection(key: "status:\(group.rawValue)", title: group.title,
                            lines: sort.column == .status
                                ? lines.filter { group.statuses.contains($0.status) }
                                : group.statuses.flatMap { s in lines.filter { $0.status == s } })
            }
        case .priority:
            out = priorityTitles.enumerated().map { rank, title in
                TaskSection(key: "priority:\(title)", title: title, lines: lines.filter { priorityRank($0.task.priority) == rank })
            }
        case .project:
            var known = projects
            for line in lines {
                for id in memberships(line.task) where !known.contains(where: { $0.id == id }) { known.append((id, id)) }
            }
            out = known.map { p in
                TaskSection(key: "project:\(p.id)", title: p.title, lines: lines.filter { memberships($0.task).contains(p.id) })
            }
            out.append(TaskSection(key: "project:", title: "No project", lines: lines.filter { memberships($0.task).isEmpty }))
        }
        return out.filter { !$0.lines.isEmpty }
    }

    /// One heading's rows with each unfolded task's subtasks under it, every
    /// level folding on its own. `unfolded` holds the ids of the tasks opened,
    /// and a `quietKey` for each quiet line opened. Open subtasks come first in
    /// their own order, then finished ones, then the quiet line. Dropped ones
    /// show only with done and dropped tasks switched on.
    public static func rows(_ lines: [TaskLine], all: [Pair], unfolded: Set<String>, show: TaskShow, now: Date) -> [TaskViewRow] {
        var out: [TaskViewRow] = []
        func under(_ p: Pair) -> TaskLine { TaskLine(task: p.task, status: p.status, needsYou: p.needsYou, subtasks: folded(p.task, all)) }
        func push(_ line: TaskLine, depth: Int, quiet: Bool) {
            let open: Bool? = line.subtasks == nil ? nil : depth < depthMax && unfolded.contains(line.task.id)
            out.append(.task(line, depth: depth, open: open, quiet: quiet))
            guard open == true else { return }
            let kids = all
                .filter { isChild($0.task, of: line.task) && (show.closed || $0.status != .dropped) }
                .sorted { a, b in
                    if a.status.isClosed != b.status.isClosed { return !a.status.isClosed }
                    if a.task.order != b.task.order { return a.task.order < b.task.order }
                    return a.task.number < b.task.number
                }
            let sunk = kids.filter { isQuiet($0, all, now: now) }
            let sunkIds = Set(sunk.map(\.task.id))
            for kid in kids where !sunkIds.contains(kid.task.id) { push(under(kid), depth: depth + 1, quiet: false) }
            guard !sunk.isEmpty else { return }
            let quietOpen = unfolded.contains(quietKey(line.task.id))
            out.append(.quiet(parent: line.task, count: sunk.count, depth: depth + 1, open: quietOpen))
            if quietOpen { for kid in sunk { push(under(kid), depth: depth + 1, quiet: true) } }
        }
        for line in lines { push(line, depth: 0, quiet: false) }
        return out
    }

    /// The numbers under the title.
    public static func counts(_ matching: [Pair], now: Date) -> TaskCounts {
        var c = TaskCounts()
        for (task, status, needsYou) in matching {
            if !status.isClosed { c.open += 1 }
            if needsYou { c.needsYou += 1 }
            if let added = added(task), now.timeIntervalSince(added) < week { c.addedThisWeek += 1 }
        }
        return c
    }

    /// "now", "5m", "3h", "2d", "3w", as the Mac's rows have it.
    public static func since(_ then: Date?, now: Date) -> String {
        guard let then else { return "" }
        let s = max(0, Int(now.timeIntervalSince(then)))
        switch s {
        case ..<60: return "now"
        case ..<3600: return "\(s / 60)m"
        case ..<86400: return "\(s / 3600)h"
        case ..<(86400 * 7): return "\(s / 86400)d"
        default: return "\(s / (86400 * 7))w"
        }
    }

    /// What a row says of the order it's in when it has no word for it
    /// otherwise: its tags, its threads, or how long ago it was added or changed.
    public static func sortedNote(_ t: PhoneTask, sort: TaskSort, now: Date) -> String? {
        func ago(_ word: String, _ then: Date?) -> String? {
            let since = since(then, now: now)
            return since.isEmpty ? nil : since == "now" ? "\(word) just now" : "\(word) \(since) ago"
        }
        switch sort.column {
        case .tags: return t.tags.flatMap { $0.isEmpty ? nil : $0.joined(separator: ", ") }
        case .threads: return t.threadIds.isEmpty ? nil : t.threadIds.count == 1 ? "1 thread" : "\(t.threadIds.count) threads"
        case .added: return ago("Added", added(t))
        case .changed: return ago("Changed", changed(t))
        case .due, .priority, .status, .title, .project: return nil
        }
    }
}
