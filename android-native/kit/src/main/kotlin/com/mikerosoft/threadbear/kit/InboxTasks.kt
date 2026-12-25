package com.mikerosoft.threadbear.kit

import java.time.LocalDate
import java.time.temporal.ChronoUnit
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.booleanOrNull

/**
 * Tasks in the Inbox (docs/protocol/task-workspace.md, "Tasks in the Inbox"):
 * the open tasks of every saved view with `inbox: true`, over its threads.
 * Each is listed once however many of those views show it, and not at all
 * while the row of a thread that's in the Inbox already stands for it, which
 * says so instead. A copy
 * of desktop/core/src/inbox_tasks.rs and inbox_priority.rs, held to the same
 * cases (shared/cases/inbox-tasks.json) as the iPhone's and the website's.
 */
object InboxTasks {
    /** How many show before "Show 4 more tasks", so a broad view can't push the threads out of sight. */
    private const val SHOWN_COUNT = 5
    /** How many days out a due date still counts as soon. */
    private const val SOON_DAYS = 3L
    /** Deep enough for any real tree, and a loop can't go on for ever. */
    private const val PARENTS_MAX = 16

    /** `tasks` go over the threads, most pressing first; `held` are left out, each by the thread in the Inbox that stands for it. */
    data class Listing(val tasks: List<TaskPair> = emptyList(), val held: Map<String, Held> = emptyMap())

    /** A task a thread's row stands for, with the day it's due, its own or its nearest parent's, as that's what put it there. */
    data class Held(val task: PhoneTask, val due: LocalDate?)

    /**
     * The tasks to list. `finished` is where an agent
     * says it finished a task, by task, and `inbox` the threads in the Inbox.
     */
    fun list(views: List<SavedTaskView>, tasks: List<TaskPair>, finished: Map<String, String>, inbox: Set<String>, clock: TaskClock): Listing {
        val feeding = views.filter { it.showsInInbox }
        if (feeding.isEmpty()) return Listing()
        val stands = mapThreadTasks(tasks, finished, clock).filterKeys { it in inbox }
        // By status, so one just ticked off keeps its place a moment (TasksStore).
        val fed = tasks.filter { pair -> !pair.status.isClosed && feeding.any { it.matches(pair, clock) } }
        val byId = fed.associateBy { it.task.id }
        val held = stands.mapNotNull { (thread, stand) -> byId[stand.first]?.let { thread to Held(it.task, stand.second) } }.toMap()
        val taken = stands.values.mapTo(HashSet()) { it.first }
        val listed = fed.filter { it.task.id !in taken }
            .map { it to Urgency(it.task.priority, TaskDates.findDueDay(it.task.due, clock.zone), clock.today) }
            .sortedWith(compareBy({ it.second.tier }, { it.second.days }, { it.second.rank }, { it.first.task.number }))
            .map { it.first }
        return Listing(listed, held)
    }

    /** How many of `total` are drawn, and how many the line under them offers. */
    fun countShown(total: Int, all: Boolean): Pair<Int, Int> =
        // A line for just one more would take the room that one would.
        if (all || total <= SHOWN_COUNT + 1) total to 0 else SHOWN_COUNT to total - SHOWN_COUNT

    private class Urgency(priority: String?, val due: LocalDate?, today: LocalDate) {
        val days: Long = due?.let { ChronoUnit.DAYS.between(today, it) } ?: Long.MAX_VALUE
        val rank: Int = when (priority) {
            "urgent" -> 0
            "high" -> 1
            "low" -> 3
            null -> 4
            else -> 2
        }
        val tier: Int = when {
            rank == 0 || days <= 0 -> 0
            rank == 1 -> 1
            days <= SOON_DAYS -> 2
            rank == 2 -> 3
            else -> 4
        }
        /** Neither a priority nor a due day. */
        val isBare: Boolean = priority == null && due == null
    }

    /**
     * The task each thread stands for, by thread: its most pressing open one,
     * leaving out one an agent finished in that thread (it waits there for a
     * tick, not for more work).
     */
    private fun mapThreadTasks(tasks: List<TaskPair>, finished: Map<String, String>, clock: TaskClock): Map<String, Pair<String, LocalDate?>> {
        val byId = HashMap<String, PhoneTask>()
        for (pair in tasks) byId.putIfAbsent(pair.task.id, pair.task)
        val order = compareBy<Pair<PhoneTask, Urgency>>({ it.second.tier }, { it.second.rank }, { it.second.days }, { it.second.isBare }, { it.first.number })
        val best = HashMap<String, Pair<PhoneTask, Urgency>>()
        for ((task, status) in tasks) {
            if (status.isClosed || task.threadIds.isEmpty()) continue
            val mine = task to inheritUrgency(task, byId, clock)
            for (thread in task.threadIds) {
                if (finished[task.id] == thread) continue
                val held = best[thread]
                if (held == null || order.compare(mine, held) < 0) best[thread] = mine
            }
        }
        return best.mapValues { it.value.first.id to it.value.second.due }
    }

    /** By a task's priority and due day, each its own or its nearest parent's. */
    private fun inheritUrgency(task: PhoneTask, byId: Map<String, PhoneTask>, clock: TaskClock): Urgency {
        var priority = task.priority
        var due = TaskDates.findDueDay(task.due, clock.zone)
        var parent = task.parentId
        for (step in 0 until PARENTS_MAX) {
            if (priority != null && due != null) break
            val above = parent?.let(byId::get) ?: break
            priority = priority ?: above.priority
            due = due ?: TaskDates.findDueDay(above.due, clock.zone)
            parent = above.parentId
        }
        return Urgency(priority, due, clock.today)
    }
}

/** Whether its open tasks show in the Inbox, ticked on the Mac. */
val SavedTaskView.showsInInbox: Boolean get() = (json["inbox"] as? JsonPrimitive)?.let { !it.isString && it.booleanOrNull == true } ?: false
