import Foundation

/// Tasks in the Inbox (docs/protocol/task-workspace.md, "Tasks in the
/// Inbox"): the open tasks of every saved view with `inbox: true`, over its
/// threads. Each is listed once however many of those views show it, and not
/// at all while the row of a thread that's in the Inbox already stands for it,
/// which says so instead.
/// A copy of desktop/core/src/inbox_tasks.rs and inbox_priority.rs, held to
/// the same cases (shared/cases/inbox-tasks.json) as Android's and the website's.
public enum InboxTasks {
    /// How many show before "Show 4 more tasks", so a broad view can't push
    /// the threads out of sight.
    static let shownCount = 5
    /// How many days out a due date still counts as soon.
    private static let soonDays = 3

    public struct Listing {
        /// The ones over the threads, most pressing first.
        public var tasks: [TaskView.Pair] = []
        /// The ones left out because a thread in the Inbox stands for them, by thread.
        public var held: [String: Held] = [:]
        public init() {}
    }

    /// A task a thread's row stands for, with the day it's due, its own or its
    /// nearest parent's, as that's what put it there.
    public struct Held {
        public var task: PhoneTask
        public var due: TaskDay?
    }

    /// The tasks to list. `finished` is where an agent
    /// says it finished a task, by task, and `inbox` the threads in the Inbox.
    public static func list(views: [SavedTaskView], tasks: [TaskView.Pair], finished: [String: String], inbox: Set<String>,
                            now: Date, timeZone: TimeZone = .current) -> Listing {
        let feeding = views.filter(\.showsInInbox)
        var out = Listing()
        guard !feeding.isEmpty else { return out }
        let today = TaskDay(date: now, timeZone: timeZone)
        let stands = threadTasks(tasks, finished: finished, today: today, timeZone: timeZone).filter { inbox.contains($0.key) }
        // By status, so one just ticked off keeps its place a moment (TasksStore).
        let fed = tasks.filter { pair in
            !pair.status.isClosed && feeding.contains {
                $0.matches(pair.task, status: pair.status, needsYou: pair.needsYou, now: now, timeZone: timeZone)
            }
        }
        let byId = Dictionary(fed.map { ($0.task.id, $0) }, uniquingKeysWith: { first, _ in first })
        out.held = stands.compactMapValues { stand in byId[stand.id].map { Held(task: $0.task, due: stand.due) } }
        let taken = Set(stands.values.map(\.id))
        out.tasks = fed.filter { !taken.contains($0.task.id) }.map { pair -> (pair: TaskView.Pair, key: [Int]) in
            let due = TaskDates.findDueDay(pair.task.due, timeZone: timeZone)
            let priority = pair.task.priority
            return (pair, [tier(priority, due, today), due.map(today.countDays(to:)) ?? .max, rank(priority), pair.task.number])
        }
        .sorted { $0.key.lexicographicallyPrecedes($1.key) }
        .map(\.pair)
        return out
    }

    /// How many of `total` are drawn, and how many the line under them offers.
    public static func countShown(_ total: Int, all: Bool) -> (shown: Int, more: Int) {
        // A line for just one more would take the room that one would.
        all || total <= shownCount + 1 ? (total, 0) : (shownCount, total - shownCount)
    }

    /// The task each thread stands for: its most pressing open one, leaving
    /// out one an agent finished in that thread (it waits there for a tick,
    /// not for more work).
    private static func threadTasks(_ tasks: [TaskView.Pair], finished: [String: String], today: TaskDay, timeZone: TimeZone) -> [String: (id: String, due: TaskDay?)] {
        let byId = Dictionary(tasks.map { ($0.task.id, $0.task) }, uniquingKeysWith: { first, _ in first })
        var best: [String: (id: String, due: TaskDay?, key: [Int])] = [:]
        for (task, status, _) in tasks where !status.isClosed && !task.threadIds.isEmpty {
            let (priority, due) = inherited(task, byId, timeZone)
            let key = [tier(priority, due, today), rank(priority), due.map(today.countDays(to:)) ?? .max,
                       priority != nil || due != nil ? 0 : 1, task.number]
            for thread in task.threadIds where finished[task.id] != thread {
                if let held = best[thread], !key.lexicographicallyPrecedes(held.key) { continue }
                best[thread] = (task.id, due, key)
            }
        }
        return best.mapValues { ($0.id, $0.due) }
    }

    /// A task's priority and due day, each its own or its nearest parent's.
    private static func inherited(_ task: PhoneTask, _ byId: [String: PhoneTask], _ timeZone: TimeZone) -> (String?, TaskDay?) {
        var priority = task.priority
        var due = TaskDates.findDueDay(task.due, timeZone: timeZone)
        var parent = task.parentId
        // Deep enough for any real tree, and a loop can't go on for ever.
        for _ in 0..<16 where priority == nil || due == nil {
            guard let above = parent.flatMap({ byId[$0] }) else { break }
            priority = priority ?? above.priority
            due = due ?? TaskDates.findDueDay(above.due, timeZone: timeZone)
            parent = above.parentId
        }
        return (priority, due)
    }

    private static func tier(_ priority: String?, _ due: TaskDay?, _ today: TaskDay) -> Int {
        let days = due.map(today.countDays(to:)) ?? .max
        if priority == "urgent" || days <= 0 { return 0 }
        if priority == "high" { return 1 }
        if days <= soonDays { return 2 }
        return rank(priority) == 2 ? 3 : 4
    }

    private static func rank(_ priority: String?) -> Int {
        switch priority {
        case "urgent": 0
        case "high": 1
        case "low": 3
        case nil: 4
        default: 2
        }
    }
}

public extension SavedTaskView {
    /// Whether its open tasks show in the Inbox, ticked on the Mac.
    var showsInInbox: Bool { extra["inbox"] == .bool(true) }
}
