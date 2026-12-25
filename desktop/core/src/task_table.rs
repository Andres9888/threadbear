//! The Tasks page's table (its List layout): which columns it has, how wide
//! they are, which fit, and the two orders a click on each heading gives.
use serde::{Deserialize, Serialize};

/// The order, saved with the app's settings or on a view. Each column of the
/// table has two: the one its first click gives, then that one turned round.
/// A saved view keeps one the Sort menu doesn't offer apart from its `sort`
/// (`TaskView::sorted_by`), as apps from before the table don't know it.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq, Serialize, Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum TaskSort {
    #[default]
    Added,
    /// Added, turned round.
    Oldest,
    Changed,
    ChangedReversed,
    Priority,
    PriorityReversed,
    Due,
    DueReversed,
    Title,
    TitleReversed,
    Status,
    StatusReversed,
    Tags,
    TagsReversed,
    Project,
    ProjectReversed,
    Threads,
    ThreadsReversed,
}

impl TaskSort {
    /// The ones the Sort menu offers, for the layouts with no headings to click.
    pub const MENU: [Self; 5] = [
        Self::Added,
        Self::Oldest,
        Self::Changed,
        Self::Priority,
        Self::Due,
    ];

    pub fn title(self) -> &'static str {
        match self {
            Self::Added => "Newest added",
            Self::Oldest => "Oldest added",
            Self::Changed => "Recently changed",
            Self::ChangedReversed => "Longest unchanged",
            Self::Priority => "Priority",
            Self::PriorityReversed => "Lowest priority",
            Self::Due => "Due date",
            Self::DueReversed => "Latest due date",
            Self::Title => "Name, A to Z",
            Self::TitleReversed => "Name, Z to A",
            Self::Status => "Status",
            Self::StatusReversed => "Status, reversed",
            Self::Tags => "Tags, A to Z",
            Self::TagsReversed => "Tags, Z to A",
            Self::Project => "Project, A to Z",
            Self::ProjectReversed => "Project, Z to A",
            Self::Threads => "Most threads",
            Self::ThreadsReversed => "Fewest threads",
        }
    }

    pub fn symbol(self) -> &'static str {
        match self {
            Self::Added => "arrow.down",
            Self::Oldest => "arrow.up",
            Self::Changed | Self::ChangedReversed => "clock",
            Self::Priority | Self::PriorityReversed => "flag",
            Self::Due | Self::DueReversed => "calendar",
            Self::Title | Self::TitleReversed => "list.bullet",
            Self::Status | Self::StatusReversed => "checklist",
            Self::Tags | Self::TagsReversed => "tag",
            Self::Project | Self::ProjectReversed => "folder",
            Self::Threads | Self::ThreadsReversed => "bubble.left",
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum TaskColumn {
    Task,
    Priority,
    Status,
    Tags,
    Project,
    Due,
    Threads,
    Added,
    /// Only with it switched on in Show, or while sorted by it.
    Changed,
}

/// The space between two columns, and at each end of a row.
pub const COLUMN_GAP: f32 = 10.;
pub const ROW_PAD: f32 = 9.;
/// The Task column gives way to the others until it's this wide.
const TASK_MIN: f32 = 220.;

impl TaskColumn {
    /// As they stand, left to right.
    pub const ALL: [Self; 9] = [
        Self::Task,
        Self::Priority,
        Self::Status,
        Self::Tags,
        Self::Project,
        Self::Due,
        Self::Threads,
        Self::Added,
        Self::Changed,
    ];

    /// The order they go in when there's no room, the least missed first.
    /// Changed is only there because it was asked for, so it goes late.
    const DROPPED: [Self; 8] = [
        Self::Threads,
        Self::Tags,
        Self::Project,
        Self::Added,
        Self::Priority,
        Self::Due,
        Self::Changed,
        Self::Status,
    ];

    pub fn heading(self) -> &'static str {
        match self {
            Self::Task => "Task",
            Self::Priority => "Priority",
            Self::Status => "Status",
            Self::Tags => "Tags",
            Self::Project => "Project",
            Self::Due => "Due",
            Self::Threads => "Threads",
            Self::Added => "Added",
            Self::Changed => "Changed",
        }
    }

    /// Its width in points. The Task column takes what's left.
    pub fn width(self) -> Option<f32> {
        match self {
            Self::Task => None,
            Self::Priority => Some(66.),
            Self::Status => Some(104.),
            Self::Tags => Some(196.),
            Self::Project => Some(142.),
            Self::Due => Some(92.),
            Self::Threads => Some(66.),
            Self::Added => Some(62.),
            Self::Changed => Some(74.),
        }
    }

    /// The order a first click on its heading gives, and the second.
    pub fn sorts(self) -> (TaskSort, TaskSort) {
        match self {
            Self::Task => (TaskSort::Title, TaskSort::TitleReversed),
            Self::Priority => (TaskSort::Priority, TaskSort::PriorityReversed),
            Self::Status => (TaskSort::Status, TaskSort::StatusReversed),
            Self::Tags => (TaskSort::Tags, TaskSort::TagsReversed),
            Self::Project => (TaskSort::Project, TaskSort::ProjectReversed),
            Self::Due => (TaskSort::Due, TaskSort::DueReversed),
            Self::Threads => (TaskSort::Threads, TaskSort::ThreadsReversed),
            Self::Added => (TaskSort::Added, TaskSort::Oldest),
            Self::Changed => (TaskSort::Changed, TaskSort::ChangedReversed),
        }
    }

    /// The column an order goes by.
    pub fn of(sort: TaskSort) -> Self {
        match sort {
            TaskSort::Added | TaskSort::Oldest => Self::Added,
            TaskSort::Changed | TaskSort::ChangedReversed => Self::Changed,
            TaskSort::Priority | TaskSort::PriorityReversed => Self::Priority,
            TaskSort::Due | TaskSort::DueReversed => Self::Due,
            TaskSort::Title | TaskSort::TitleReversed => Self::Task,
            TaskSort::Status | TaskSort::StatusReversed => Self::Status,
            TaskSort::Tags | TaskSort::TagsReversed => Self::Tags,
            TaskSort::Project | TaskSort::ProjectReversed => Self::Project,
            TaskSort::Threads | TaskSort::ThreadsReversed => Self::Threads,
        }
    }

    /// What a click on its heading sorts by, with `now` the order in use.
    pub fn click(self, now: TaskSort) -> TaskSort {
        let (first, second) = self.sorts();
        if now == first {
            second
        } else {
            first
        }
    }
}

impl TaskSort {
    /// The nearest one the Sort menu offers, which every app knows.
    pub fn menu(self) -> Self {
        if Self::MENU.contains(&self) {
            return self;
        }
        let first = TaskColumn::of(self).sorts().0;
        if Self::MENU.contains(&first) {
            first
        } else {
            Self::Added
        }
    }

    /// Whether it's the order a second click on its heading gives.
    pub fn is_reversed(self) -> bool {
        TaskColumn::of(self).sorts().1 == self
    }

    /// The arrow by its heading: up for the smallest, soonest or A first.
    pub fn arrow(self) -> &'static str {
        let falls_first = matches!(
            TaskColumn::of(self),
            TaskColumn::Priority | TaskColumn::Threads | TaskColumn::Added | TaskColumn::Changed
        );
        if falls_first == self.is_reversed() {
            "arrow.up"
        } else {
            "arrow.down"
        }
    }

    /// The order in words, for a heading's tip ("Sort by due date, soonest first").
    pub fn describe(self) -> &'static str {
        match self {
            Self::Added => "when it was added, newest first",
            Self::Oldest => "when it was added, oldest first",
            Self::Changed => "when it last changed, newest first",
            Self::ChangedReversed => "when it last changed, oldest first",
            Self::Priority => "priority, highest first",
            Self::PriorityReversed => "priority, lowest first",
            Self::Due => "due date, soonest first",
            Self::DueReversed => "due date, latest first",
            Self::Title => "name, A to Z",
            Self::TitleReversed => "name, Z to A",
            Self::Status => "status, Needs you first",
            Self::StatusReversed => "status, Needs you last",
            Self::Tags => "tags, A to Z",
            Self::TagsReversed => "tags, Z to A",
            Self::Project => "project, A to Z",
            Self::ProjectReversed => "project, Z to A",
            Self::Threads => "threads, most first",
            Self::ThreadsReversed => "threads, fewest first",
        }
    }
}

/// The columns a table `width` points wide has room for, left to right. The
/// one it's sorted by never goes: with it gone, nothing would say why the rows
/// are in the order they are.
pub fn fit_columns(width: f32, sort: TaskSort, changed: bool) -> Vec<TaskColumn> {
    let by = TaskColumn::of(sort);
    let mut columns: Vec<TaskColumn> = TaskColumn::ALL
        .into_iter()
        .filter(|c| *c != TaskColumn::Changed || changed || by == TaskColumn::Changed)
        .collect();
    let needs = |columns: &[TaskColumn]| {
        columns
            .iter()
            .filter_map(|c| c.width())
            .map(|w| w + COLUMN_GAP)
            .sum::<f32>()
            + TASK_MIN
            + ROW_PAD * 2.
    };
    for column in TaskColumn::DROPPED {
        if needs(&columns) <= width {
            break;
        }
        if column != by {
            columns.retain(|c| *c != column);
        }
    }
    columns
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_heading_flips_its_own_order_and_starts_afresh_from_another() {
        for column in TaskColumn::ALL {
            let (first, second) = column.sorts();
            assert_eq!(
                (TaskColumn::of(first), TaskColumn::of(second)),
                (column, column)
            );
            assert_eq!((first.is_reversed(), second.is_reversed()), (false, true));
            assert_eq!(column.click(first), second);
            assert_eq!(column.click(second), first);
            assert_ne!(first.arrow(), second.arrow(), "{column:?}");
        }
        assert_eq!(TaskColumn::Due.click(TaskSort::Oldest), TaskSort::Due);
        assert_eq!(TaskSort::Added.arrow(), "arrow.down");
        assert_eq!(TaskSort::Due.arrow(), "arrow.up");
    }

    #[test]
    fn a_narrow_table_drops_columns_but_never_the_one_it_is_sorted_by() {
        use TaskColumn::*;
        let fit = |width, sort| fit_columns(width, sort, false);
        let every = [Task, Priority, Status, Tags, Project, Due, Threads, Added];
        assert_eq!(fit(1200., TaskSort::Added), every);
        assert_eq!(
            fit(1000., TaskSort::Added),
            [Task, Priority, Status, Tags, Project, Due, Added]
        );
        assert_eq!(
            fit(900., TaskSort::Added),
            [Task, Priority, Status, Project, Due, Added]
        );
        // Beside a thread.
        assert_eq!(
            fit(660., TaskSort::Added),
            [Task, Priority, Status, Due, Added]
        );
        assert_eq!(fit(490., TaskSort::Added), [Task, Status, Added]);
        assert_eq!(fit(490., TaskSort::Tags), [Task, Tags]);
        assert_eq!(fit(0., TaskSort::Title), [Task]);
        assert_eq!(fit(0., TaskSort::Threads), [Task, Threads]);
    }

    #[test]
    fn changed_shows_when_switched_on_or_sorted_by() {
        assert!(!fit_columns(2000., TaskSort::Added, false).contains(&TaskColumn::Changed));
        assert!(fit_columns(2000., TaskSort::Added, true).contains(&TaskColumn::Changed));
        assert!(fit_columns(0., TaskSort::Changed, false).contains(&TaskColumn::Changed));
        // Switched on in a narrow pane, it shows before most of the others.
        assert_eq!(
            fit_columns(490., TaskSort::Title, true),
            [TaskColumn::Task, TaskColumn::Status, TaskColumn::Changed]
        );
    }
}
