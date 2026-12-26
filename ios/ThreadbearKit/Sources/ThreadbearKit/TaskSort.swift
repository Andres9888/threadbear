import Foundation

/// What the Tasks page can be sorted by: the columns of the Mac's and the
/// website's table (desktop/core/src/task_table.rs, web/src/task-table.ts),
/// which the phone has as headings over its list. In the order they take there.
public enum TaskColumn: String, CaseIterable, Sendable {
    case due, priority, status, title, project, tags, threads, added, changed

    public var heading: String {
        switch self {
        case .due: "Due"
        case .priority: "Priority"
        case .status: "Status"
        case .title: "Name"
        case .project: "Project"
        case .tags: "Tags"
        case .threads: "Threads"
        case .added: "Added"
        case .changed: "Changed"
        }
    }

    /// The order the first tap on its heading gives.
    public var sort: TaskSort {
        switch self {
        case .due: .due
        case .priority: .priority
        case .status: .status
        case .title: .title
        case .project: .project
        case .tags: .tags
        case .threads: .threads
        case .added: .added
        case .changed: .changed
        }
    }

    /// What another tap gives.
    public var reversed: TaskSort {
        switch self {
        case .due: .dueReversed
        case .priority: .priorityReversed
        case .status: .statusReversed
        case .title: .titleReversed
        case .project: .projectReversed
        case .tags: .tagsReversed
        case .threads: .threadsReversed
        case .added: .oldest
        case .changed: .changedReversed
        }
    }

    /// What a tap on its heading sorts by, with `now` the order in use.
    public func tapped(_ now: TaskSort) -> TaskSort { now == sort ? reversed : sort }
}

/// Every order there is: each column's, and that one turned round. All of them
/// run through shared/cases/task-table.json on each app.
public enum TaskSort: String, CaseIterable, Sendable {
    case added, oldest, changed, changedReversed, priority, priorityReversed, due, dueReversed
    case title, titleReversed, status, statusReversed, tags, tagsReversed
    case project, projectReversed, threads, threadsReversed

    public var column: TaskColumn {
        switch self {
        case .added, .oldest: .added
        case .changed, .changedReversed: .changed
        case .priority, .priorityReversed: .priority
        case .due, .dueReversed: .due
        case .title, .titleReversed: .title
        case .status, .statusReversed: .status
        case .tags, .tagsReversed: .tags
        case .project, .projectReversed: .project
        case .threads, .threadsReversed: .threads
        }
    }

    public var isReversed: Bool { self == column.reversed }

    /// Which way it goes, for VoiceOver and the menu ("soonest first").
    public var way: String {
        switch self {
        case .added, .changed: "newest first"
        case .oldest, .changedReversed: "oldest first"
        case .priority: "highest first"
        case .priorityReversed: "lowest first"
        case .due: "soonest first"
        case .dueReversed: "latest first"
        case .title, .tags, .project: "A to Z"
        case .titleReversed, .tagsReversed, .projectReversed: "Z to A"
        case .status: "Needs you first"
        case .statusReversed: "Needs you last"
        case .threads: "most first"
        case .threadsReversed: "fewest first"
        }
    }

    /// Whether its heading's arrow points up: the smallest, soonest or A first.
    public var pointsUp: Bool {
        switch column {
        case .priority, .threads, .added, .changed: isReversed
        case .due, .status, .title, .project, .tags: !isReversed
        }
    }

    /// The orders every app knows, from before the headings.
    static let shared: Set<TaskSort> = [.added, .oldest, .changed, .priority, .due]

    /// The nearest one of those.
    var nearestShared: TaskSort {
        if Self.shared.contains(self) { return self }
        return Self.shared.contains(column.sort) ? column.sort : .added
    }

    /// A saved view's order: `order`, while its nearest shared one is the
    /// view's `sort`. An `order` that isn't was left by an app from before the
    /// headings picking another sort, so `sort` holds.
    static func read(sort: String?, order: String?) -> TaskSort? {
        guard let sort = sort.flatMap(TaskSort.init(rawValue:)), shared.contains(sort) else { return nil }
        if let order = order.flatMap(TaskSort.init(rawValue:)), order.nearestShared == sort { return order }
        return sort
    }
}
