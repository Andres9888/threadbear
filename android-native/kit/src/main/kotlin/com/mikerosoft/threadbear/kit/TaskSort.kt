package com.mikerosoft.threadbear.kit

/**
 * What the Tasks page can be sorted by: the columns of the Mac's and the
 * website's table (desktop/core/src/task_table.rs, web/src/task-table.ts),
 * which the phone has as headings over its list, in this order (TaskSort.swift).
 */
enum class TaskColumn(val heading: String) {
    DUE("Due"),
    PRIORITY("Priority"),
    STATUS("Status"),
    TITLE("Name"),
    PROJECT("Project"),
    TAGS("Tags"),
    THREADS("Threads"),
    ADDED("Added"),
    CHANGED("Changed");

    /** The order the first tap on its heading gives. */
    val sort: TaskSort get() = TaskSort.entries.first { it.column == this && !it.isReversed }

    /** What another tap gives. */
    val reversed: TaskSort get() = TaskSort.entries.first { it.column == this && it.isReversed }

    /** What a tap on its heading sorts by, with `now` the order in use. */
    fun tapped(now: TaskSort): TaskSort = if (now == sort) reversed else sort
}

/**
 * Every order there is: each column's, and that one turned round. `way` is
 * which way it goes, for TalkBack and the menu. All of them run through
 * shared/cases/task-table.json on each app.
 */
enum class TaskSort(val wire: String, val column: TaskColumn, val isReversed: Boolean, val way: String) {
    ADDED("added", TaskColumn.ADDED, false, "newest first"),
    OLDEST("oldest", TaskColumn.ADDED, true, "oldest first"),
    CHANGED("changed", TaskColumn.CHANGED, false, "newest first"),
    CHANGED_REVERSED("changedReversed", TaskColumn.CHANGED, true, "oldest first"),
    PRIORITY("priority", TaskColumn.PRIORITY, false, "highest first"),
    PRIORITY_REVERSED("priorityReversed", TaskColumn.PRIORITY, true, "lowest first"),
    DUE("due", TaskColumn.DUE, false, "soonest first"),
    DUE_REVERSED("dueReversed", TaskColumn.DUE, true, "latest first"),
    TITLE("title", TaskColumn.TITLE, false, "A to Z"),
    TITLE_REVERSED("titleReversed", TaskColumn.TITLE, true, "Z to A"),
    STATUS("status", TaskColumn.STATUS, false, "Needs you first"),
    STATUS_REVERSED("statusReversed", TaskColumn.STATUS, true, "Needs you last"),
    TAGS("tags", TaskColumn.TAGS, false, "A to Z"),
    TAGS_REVERSED("tagsReversed", TaskColumn.TAGS, true, "Z to A"),
    PROJECT("project", TaskColumn.PROJECT, false, "A to Z"),
    PROJECT_REVERSED("projectReversed", TaskColumn.PROJECT, true, "Z to A"),
    THREADS("threads", TaskColumn.THREADS, false, "most first"),
    THREADS_REVERSED("threadsReversed", TaskColumn.THREADS, true, "fewest first");

    /** Whether its heading's arrow points up: the smallest, soonest or A first. */
    val pointsUp: Boolean
        get() = when (column) {
            TaskColumn.PRIORITY, TaskColumn.THREADS, TaskColumn.ADDED, TaskColumn.CHANGED -> isReversed
            else -> !isReversed
        }

    /** The nearest order every app knows, from before the headings. */
    val nearestShared: TaskSort get() = if (this in shared) this else column.sort.takeIf { it in shared } ?: ADDED

    companion object {
        private val shared by lazy { setOf(ADDED, OLDEST, CHANGED, PRIORITY, DUE) }

        fun of(wire: String?) = entries.firstOrNull { it.wire == wire }

        /**
         * A saved view's order: `order`, while its nearest shared one is the
         * view's `sort`. An `order` that isn't was left by an app from before
         * the headings picking another sort, so `sort` holds.
         */
        fun read(sort: String?, order: String?): TaskSort? {
            val known = of(sort)?.takeIf { it in shared } ?: return null
            return of(order)?.takeIf { it.nearestShared == known } ?: known
        }
    }
}
