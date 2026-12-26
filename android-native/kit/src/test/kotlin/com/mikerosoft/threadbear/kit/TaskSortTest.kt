package com.mikerosoft.threadbear.kit

import java.io.File
import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertNull
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.int

/** The headings over the Tasks list and the orders they give (the iPhone's TaskSortTests). */
class TaskSortTest {
    /** Every order, as the Mac and the website give it. */
    @Test fun theSharedCases() {
        val file = parseJson(File("../../shared/cases/task-table.json").readText()) as JsonObject
        val needsYou = file.arr("needsYou")!!.map { (it as JsonPrimitive).content }.toSet()
        val projects = file.arr("projects")!!.map { p -> (p as JsonArray).map { (it as JsonPrimitive).content }.let { ProjectName(it[0], it[1]) } }
        val all = file.arr("tasks")!!.map { PhoneTask.read(it as JsonObject) }.map { t -> TaskPair(t, ProjectTasks.status(t) { null }, t.id in needsYou) }
        val cases = file.arr("cases")!!.map { it as JsonObject }
        assertEquals(TaskSort.entries.map { it.wire }.toSet(), cases.map { it.str("sort") }.toSet())
        for (c in cases) {
            val sort = TaskSort.of(c.str("sort"))!!
            val lines = TaskView.lines(all, TaskView.Kids(all), TaskShow(), sort, projects)
            assertEquals(c.arr("expect")!!.map { (it as JsonPrimitive).int }, lines.map { it.task.number }, c.str("name"))
            assertEquals(c.str("menu"), sort.nearestShared.wire, c.str("name"))
        }
    }

    @Test fun aTapSortsByAHeadingAndAnotherTurnsItRound() {
        assertEquals(TaskSort.DUE, TaskColumn.DUE.tapped(TaskSort.ADDED))
        assertEquals(TaskSort.DUE_REVERSED, TaskColumn.DUE.tapped(TaskSort.DUE))
        assertEquals(TaskSort.DUE, TaskColumn.DUE.tapped(TaskSort.DUE_REVERSED))
        assertEquals(TaskSort.OLDEST, TaskColumn.ADDED.tapped(TaskSort.ADDED))
        for (c in TaskColumn.entries) assertEquals(!c.sort.pointsUp, c.reversed.pointsUp)
        assertEquals(listOf(true, true, false, false), listOf(TaskSort.DUE, TaskSort.TITLE, TaskSort.PRIORITY, TaskSort.ADDED).map { it.pointsUp })
    }

    @Test fun aViewsExactOrderIsReadFromBesideItsSort() {
        assertEquals(TaskSort.TITLE_REVERSED, TaskSort.read("added", "titleReversed"))
        assertEquals(TaskSort.DUE_REVERSED, TaskSort.read("due", "dueReversed"))
        assertEquals(TaskSort.PRIORITY, TaskSort.read("priority", "dueReversed"), "an order another sort left behind")
        assertEquals(TaskSort.DUE, TaskSort.read("due", null))
        assertNull(TaskSort.read("title", null), "no app writes that")
        assertNull(TaskSort.read(null, "title"))
    }

    @Test fun groupedByStatusASortByStatusKeepsItsOwnDirection() {
        val all = listOf(task(1, "next", list = "Up next"), task(2, "plain"), task(3, "later", list = "Backlog"))
            .map { t -> TaskPair(t, ProjectTasks.status(t) { null }, false) }
        fun titles(sort: TaskSort) = TaskView.sections(TaskView.lines(all, TaskView.Kids(all), TaskShow(), sort), TaskGroup.STATUS, emptyList(), sort)
            .flatMap { s -> s.lines.map { it.task.title } }
        assertEquals(titles(TaskSort.STATUS).reversed(), titles(TaskSort.STATUS_REVERSED))
        assertEquals(titles(TaskSort.STATUS), titles(TaskSort.TITLE_REVERSED), "any other sort is within each status")
    }

    @Test fun aRowSaysWhatItsSortedByWhenNothingElseOnItDoes() {
        val now = Instant.parse("2026-12-20T12:00:00Z")
        val plain = task(1, added = "2026-12-18T10:00:00Z", changed = "2026-12-20T12:00:00Z")
        assertEquals("Added 2d ago", TaskView.sortedNote(plain, TaskSort.ADDED, now))
        assertEquals("Changed just now", TaskView.sortedNote(plain, TaskSort.CHANGED_REVERSED, now))
        assertNull(TaskView.sortedNote(plain, TaskSort.TAGS, now))
        assertNull(TaskView.sortedNote(plain, TaskSort.THREADS, now))
        val full = plain.copy(tags = listOf("home", "garden"), threadIds = listOf("a"))
        assertEquals("home, garden", TaskView.sortedNote(full, TaskSort.TAGS_REVERSED, now))
        assertEquals("1 thread", TaskView.sortedNote(full, TaskSort.THREADS, now))
        assertNull(TaskView.sortedNote(full, TaskSort.DUE, now))
    }
}
