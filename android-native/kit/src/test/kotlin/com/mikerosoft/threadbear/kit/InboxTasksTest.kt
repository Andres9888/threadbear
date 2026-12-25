package com.mikerosoft.threadbear.kit

import java.io.File
import java.time.Instant
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/** Tasks in the Inbox, against the cases the desktop app, the iPhone and the website run too. */
class InboxTasksTest {
    @Test fun theSharedCases() {
        val file = parseJson(File("../../shared/cases/inbox-tasks.json").readText()) as JsonObject
        val clock = TaskClock(Instant.parse(file.needStr("now")), ZoneOffset.UTC)
        val cases = file.arr("cases")!!.map { it as JsonObject }
        assertTrue(cases.size >= 18)
        for (c in cases) {
            fun words(key: String) = c.arr(key).orEmpty().map { (it as JsonPrimitive).content }
            val tasks = c.arr("tasks")!!.map { PhoneTask.read(it as JsonObject) }
                .map { TaskPair(it, ProjectTasks.status(it) { null }, ProjectTasks.needsYou(it) { null }) }
            val finished = c.arr("finished").orEmpty().associate { (it as JsonObject).needStr("taskId") to it.needStr("threadId") }
            val got = InboxTasks.list(SavedTaskView.listViews(c["views"]), tasks, finished, words("inbox").toSet(), clock)
            assertEquals(words("expect"), got.tasks.map { it.task.id }, c.needStr("name"))
            (c["held"] as? JsonObject)?.let { held ->
                assertEquals(held.mapValues { (it.value as JsonPrimitive).content }, got.held.mapValues { it.value.task.id }, c.needStr("name"))
            }
        }
    }

    /** The row's tag says the date that put the task there, a parent's too. */
    @Test fun aHeldTaskHasItsParentsDueDay() {
        fun task(json: String) = PhoneTask.read(parseJson(json) as JsonObject).let { TaskPair(it, ProjectTasks.status(it) { null }, false) }
        val views = SavedTaskView.listViews(parseJson("""[{ "id": "a", "name": "A", "filter": { "all": [] }, "inbox": true }]"""))
        val tasks = listOf(
            task("""{"id":"top","number":1,"projectId":"p","type":"task","title":"t","state":"todo","threadIds":[],"order":1,"rev":1,"due":"2026-12-22"}"""),
            task("""{"id":"child","number":2,"projectId":"p","type":"task","title":"t","state":"todo","threadIds":["t"],"order":2,"rev":1,"parentId":"top"}"""),
        )
        val held = InboxTasks.list(views, tasks, emptyMap(), setOf("t"), TaskClock(Instant.parse("2026-12-23T03:00:00Z"), ZoneOffset.UTC)).held["t"]
        assertEquals("child", held?.task?.id)
        assertEquals(java.time.LocalDate.of(2026, 12, 22), held?.due)
    }

    /** A due time goes by the day its row says, the phone's own. */
    @Test fun aDueTimeGoesByTheLocalDay() {
        fun task(n: Int, due: String) = PhoneTask.read(
            parseJson("""{"id":"$n","number":$n,"projectId":"p","type":"task","title":"t","state":"todo","threadIds":[],"order":1,"rev":1,"due":"$due"}""") as JsonObject,
        ).let { TaskPair(it, ProjectTasks.status(it) { null }, false) }
        val views = SavedTaskView.listViews(parseJson("""[{ "id": "a", "name": "A", "filter": { "all": [] }, "inbox": true }]"""))
        // 23:00 UTC on the 23rd is the 24th in Perth, after a plain 23rd with a higher number.
        val tasks = listOf(task(1, "2026-12-23T23:00:00Z"), task(2, "2026-12-23"))
        fun order(zone: String) = InboxTasks.list(views, tasks, emptyMap(), emptySet(), TaskClock(Instant.parse("2026-12-23T03:00:00Z"), java.time.ZoneId.of(zone)))
            .tasks.map { it.task.number }
        assertEquals(listOf(1, 2), order("UTC"))
        assertEquals(listOf(2, 1), order("Australia/Perth"))
    }

    @Test fun oneMoreThanFitsIsJustShown() {
        assertEquals(6 to 0, InboxTasks.countShown(6, all = false))
        assertEquals(5 to 4, InboxTasks.countShown(9, all = false))
        assertEquals(9 to 0, InboxTasks.countShown(9, all = true))
    }

    /** The phone keeps the views as they came (AppModel's setLocalTaskViews): the tick has to survive. */
    @Test fun theTickSurvivesSaving() {
        val views = SavedTaskView.listViews(parseJson("""[{ "id": "a", "name": "A", "inbox": true }, { "id": "b", "name": "B" }, { "id": "c", "name": "C", "inbox": "true" }]"""))
        val back = SavedTaskView.listViews(parseJson(JsonArray(views.map { it.json }).toString()))
        assertEquals(listOf(true, false, false), back.map { it.showsInInbox })
    }
}
