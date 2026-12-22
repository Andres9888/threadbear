package com.mikerosoft.threadbear.kit

import java.time.ZoneOffset
import java.time.format.DateTimeFormatter
import java.time.Instant
import kotlinx.serialization.json.JsonObject

/**
 * A task or open question, as `phone:allTasks` gives it
 * (docs/protocol/projects.md, "Tasks"; ProjectTasks.swift).
 */
data class PhoneTask(
    val id: String,
    val number: Int,
    val projectId: String,
    val title: String,
    val type: Kind = Kind.TASK,
    val state: State = State.TODO,
    val projectIds: List<String>? = null,
    val tags: List<String>? = null,
    val list: String? = null,
    /** Who it's on: "you", "agent" or "person". */
    val ownerKind: String? = null,
    val ownerName: String? = null,
    val parentId: String? = null,
    val threadIds: List<String> = emptyList(),
    val order: Double = number.toDouble(),
    val rev: Int = 1,
    val closedAt: String? = null,
    /** "urgent", "high", "medium" or "low". */
    val priority: String? = null,
    /** "feature", "bug" or "chore": the work it is, unlike `type`. */
    val kind: String? = null,
    /** An ISO date or time. */
    val due: String? = null,
    /** Who added it: "you", "agent" or "librarian". */
    val by: String? = null,
    val details: String? = null,
    val createdAt: String? = null,
    val updatedAt: String? = null,
) {
    enum class Kind(val wire: String) { TASK("task"), QUESTION("question") }

    enum class State(val wire: String) { TODO("todo"), DOING("doing"), WAITING("waiting"), DONE("done"), DROPPED("dropped") }

    val isClosed: Boolean get() = state == State.DONE || state == State.DROPPED

    companion object {
        fun read(o: JsonObject): PhoneTask {
            val number = o.needNum("number").toInt()
            val owner = o.obj("owner")
            return PhoneTask(
                id = o.needStr("id"),
                number = number,
                projectId = o.needStr("projectId"),
                title = o.needStr("title"),
                type = Kind.entries.firstOrNull { it.wire == o.str("type") } ?: throw BadRow("No type"),
                state = State.entries.firstOrNull { it.wire == o.str("state") } ?: throw BadRow("No state"),
                projectIds = o.strings("projectIds"),
                tags = o.strings("tags"),
                list = o.str("list"),
                ownerKind = owner?.str("kind"),
                ownerName = owner?.str("name"),
                parentId = o.str("parentId"),
                threadIds = o.strings("threadIds") ?: emptyList(),
                order = o.num("order") ?: number.toDouble(),
                rev = o.needNum("rev").toInt(),
                closedAt = o.str("closedAt"),
                priority = o.str("priority"),
                kind = o.str("kind"),
                due = o.str("due"),
                by = o.str("by"),
                details = o.str("details"),
                createdAt = o.str("createdAt"),
                updatedAt = o.str("updatedAt"),
            )
        }
    }
}

/** Where a task goes on the page. `word` is what a saved view's status field calls it. */
enum class TaskStatus(val word: String, val heading: String) {
    NEEDS_YOU("needsYou", "Needs you"),
    DOING("doing", "In progress"),
    WAITING("waiting", "Waiting"),
    TODO("todo", "To do"),
    DONE("done", "Done"),
    DROPPED("dropped", "Dropped");

    val isClosed: Boolean get() = this == DONE || this == DROPPED
}

/** What a task's thread is doing, for its status. */
enum class TaskThreadLive { NEEDS_YOU, RUNNING }

object ProjectTasks {
    fun status(t: PhoneTask, thread: (String) -> TaskThreadLive?): TaskStatus {
        if (t.state == PhoneTask.State.DONE) return TaskStatus.DONE
        if (t.state == PhoneTask.State.DROPPED) return TaskStatus.DROPPED
        val lives = t.threadIds.mapNotNull(thread)
        if (TaskThreadLive.NEEDS_YOU in lives) return TaskStatus.NEEDS_YOU
        val running = TaskThreadLive.RUNNING in lives
        // A question or task on Mike whose thread is running is in progress
        // until the thread stops, as on the Mac.
        if (t.type == PhoneTask.Kind.QUESTION || t.ownerKind == "you") return if (running) TaskStatus.DOING else TaskStatus.NEEDS_YOU
        if (t.state == PhoneTask.State.DOING || running) return TaskStatus.DOING
        return if (t.state == PhoneTask.State.WAITING) TaskStatus.WAITING else TaskStatus.TODO
    }
}

/** One entry of a task's history (`phone:taskActivity`). */
data class PhoneTaskActivity(
    val id: String,
    val taskId: String,
    val kind: String,
    val by: String,
    val body: String,
    val createdAt: String,
    /** The thread the change came from. */
    val threadId: String? = null,
    /** The agent's provider and model, on an agent's change; none on older entries. */
    val provider: String? = null,
    val model: String? = null,
) {
    companion object {
        fun read(o: JsonObject) = PhoneTaskActivity(
            id = o.needStr("id"), taskId = o.needStr("taskId"), kind = o.needStr("kind"), by = o.needStr("by"),
            body = o.needStr("body"), createdAt = o.needStr("createdAt"),
            threadId = o.str("threadId"), provider = o.str("provider"), model = o.str("model"),
        )
    }
}

/** A task the user owns that an agent says it finished, and the thread whose Done card it waits on (API 161). */
data class PhoneAgentFinished(val taskId: String, val threadId: String) {
    companion object {
        fun read(o: JsonObject) = PhoneAgentFinished(o.needStr("taskId"), o.needStr("threadId"))
    }
}

/** A time as the runner writes it: UTC to the millisecond. */
internal fun isoText(at: Instant): String = DateTimeFormatter.ofPattern("yyyy-MM-dd'T'HH:mm:ss.SSS'Z'").withZone(ZoneOffset.UTC).format(at)
