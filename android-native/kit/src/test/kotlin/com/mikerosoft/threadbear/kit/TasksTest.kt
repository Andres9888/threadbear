package com.mikerosoft.threadbear.kit

import java.time.Instant
import java.time.LocalDate
import java.time.ZoneId
import java.time.ZoneOffset
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.test.runTest
import kotlinx.serialization.json.JsonObject

private val SATURDAY: LocalDate = LocalDate.of(2026, 12, 19)
private val CLOCK = TaskClock(Instant.parse("2026-12-19T12:00:00Z"), ZoneOffset.UTC)

internal fun task(
    n: Int, title: String = "T$n", state: PhoneTask.State = PhoneTask.State.TODO, type: PhoneTask.Kind = PhoneTask.Kind.TASK,
    priority: String? = null, due: String? = null, list: String? = null, projectIds: List<String>? = null, projectId: String = "p1",
    parent: Int? = null, owner: String? = null, by: String? = "you", added: String? = null, changed: String? = added, rev: Int = 1,
    threadIds: List<String> = emptyList(),
) = PhoneTask(
    id = "k$n", number = n, projectId = projectId, title = title, type = type, state = state, projectIds = projectIds, list = list,
    ownerKind = owner, parentId = parent?.let { "k$it" }, priority = priority, due = due, by = by, createdAt = added, updatedAt = changed, rev = rev,
    threadIds = threadIds,
)

/** The phone Tasks page's logic, as the iPhone's TaskPageTests, TaskViewTests and TaskCaptureTests have it. */
class TasksTest {
    private fun pairs(tasks: List<PhoneTask>) = tasks.map { TaskPair(it, ProjectTasks.status(it) { null }) }
    private fun lines(tasks: List<PhoneTask>, show: TaskShow = TaskShow(), sort: TaskSort = TaskSort.ADDED): List<TaskLine> =
        pairs(tasks).let { TaskView.lines(it, TaskView.Kids(it), show, sort) }
    private fun titles(lines: List<TaskLine>) = lines.map { it.task.title }
    private fun views(text: String) = SavedTaskView.listViews(parseJson(text))

    // Reading

    @Test fun aTaskIsReadAndABadOneIsSkipped() = runTest {
        val t = FakeTransport()
        t.subscriptions = { _, _ ->
            listOf(
                """[{"id":"t","number":1,"projectId":"unfiled","type":"task","title":"T","state":"todo","threadIds":["th"],"order":1.5,"rev":4,"by":"agent",
                "priority":"high","due":"2026-12-20","kind":"bug","owner":{"kind":"person","name":"Sam"},"tags":["a"],"projectIds":[],
                "createdAt":"2026-12-16T05:57:36.174Z","updatedAt":"2026-12-16T06:00:00Z"},{"id":"odd","number":2,"type":"task","state":"elsewhere"}]""",
            )
        }
        val task = PhoneBackend(t, "tok").allTasks("mac").first().single()
        assertEquals("phone:allTasks" to "\"mac\"", t.calls.last().let { it.first to it.second["runnerId"].toString() })
        assertEquals(listOf("agent", "high", "2026-12-20", "bug", "person", "Sam"), listOf(task.by, task.priority, task.due, task.kind, task.ownerKind, task.ownerName))
        assertEquals(4, task.rev)
        assertEquals(1.5, task.order)
        assertEquals(Instant.parse("2026-12-16T05:57:36.174Z"), TaskView.added(task))
        assertEquals(emptyList(), TaskView.memberships(task))
    }

    @Test fun aThreadsStateIsItsTasksStatus() {
        fun status(t: PhoneTask, live: TaskThreadLive?) = ProjectTasks.status(t) { live }
        val mine = task(1, owner = "you", threadIds = listOf("a"))
        assertEquals(TaskStatus.NEEDS_YOU, status(mine, null))
        assertEquals(TaskStatus.DOING, status(mine, TaskThreadLive.RUNNING))
        val waiting = task(2, state = PhoneTask.State.WAITING, threadIds = listOf("a"))
        assertEquals(listOf(TaskStatus.WAITING, TaskStatus.DOING, TaskStatus.NEEDS_YOU), listOf(null, TaskThreadLive.RUNNING, TaskThreadLive.NEEDS_YOU).map { status(waiting, it) })
        assertEquals(TaskStatus.DONE, status(waiting.copy(state = PhoneTask.State.DONE), TaskThreadLive.NEEDS_YOU))
    }

    // Days

    @Test fun readsPlainDaysAndTimesWhereThePhoneIs() {
        val perth = ZoneOffset.ofHours(8)
        val the21st = LocalDate.of(2026, 12, 21)
        assertEquals(the21st, TaskDates.findDueDay("2026-12-21", perth))
        // 16:00 UTC on the 20th is the 21st in Perth, still the 20th in London.
        assertEquals(the21st, TaskDates.findDueDay("2026-12-20T16:00:00Z", perth))
        assertEquals(LocalDate.of(2026, 12, 20), TaskDates.findDueDay("2026-12-20T16:00:00.000Z", ZoneId.of("Europe/London")))
        for (bad in listOf("not a date", null, "2026-13-01", "2026-02-30", "")) assertNull(TaskDates.findDueDay(bad, perth))
    }

    @Test fun dueLabelsSayHowLateOrWhichDay() {
        fun label(days: Long) = TaskDates.getDueLabel(SATURDAY.plusDays(days), SATURDAY)
        assertEquals(DueLabel("2 days late", DueTone.LATE), label(-2))
        assertEquals(DueLabel("Yesterday", DueTone.LATE), label(-1))
        assertEquals(DueLabel("Today", DueTone.TODAY), label(0))
        assertEquals(DueLabel("Mon 21", DueTone.UPCOMING), label(2))
        assertEquals(DueLabel("Fri 25", DueTone.UPCOMING), label(6))
        assertEquals(DueLabel("Sat 26 Dec", DueTone.UPCOMING), label(7))
        assertEquals(DueLabel("Fri 8 Jan 2027", DueTone.UPCOMING), label(20))
    }

    @Test fun quickPicksAreTodayTomorrowMondayAndTheWeekAfter() {
        fun picks(day: LocalDate) = TaskDates.listDuePicks(day).map { "${it.title} ${it.day}" }
        assertEquals(listOf("Today 2026-12-19", "Tomorrow 2026-12-20", "Monday 2026-12-21", "Next week 2026-12-28"), picks(SATURDAY))
        // On a Sunday the coming Monday is tomorrow, so it isn't offered twice.
        assertEquals(listOf("Today 2026-12-20", "Tomorrow 2026-12-21", "Next week 2026-12-28"), picks(SATURDAY.plusDays(1)))
        // On a Monday it's the next one.
        assertEquals(listOf("Today 2026-12-21", "Tomorrow 2026-12-22", "Monday 2026-12-28", "Next week 2027-01-04"), picks(SATURDAY.plusDays(2)))
    }

    // Chips

    @Test fun pressingIsOverdueDueTodayOrUrgent() {
        val tasks = listOf(
            task(1, due = "2026-12-17"), task(2, due = "2026-12-19"), task(3, priority = "urgent"),
            task(4, priority = "urgent", due = "2026-12-18"), // both, counted once
            task(5, due = "2026-12-20"), // tomorrow: no
            task(6, state = PhoneTask.State.DONE, due = "2026-12-17"), // closed: no
            task(7, due = "2026-12-18T23:30:00Z"), // a time: its local day
        )
        assertEquals(listOf(1, 2, 3, 4, 7), tasks.filter { TaskFilters.isPressing(it, CLOCK) }.map { it.number })
        val counts = TaskFilters.countOpenTasks(pairs(tasks), TaskFilter.fixed, CLOCK)
        assertEquals(5, counts[TaskFilter.Pressing])
        assertEquals(6, counts[TaskFilter.All])
    }

    @Test fun chipsMatchTheMacsViews() {
        val tasks = listOf(
            task(1, list = "Up next"), task(2, list = "Backlog"),
            task(3, state = PhoneTask.State.DOING, list = "Backlog"), // in progress, not Backlog
            task(4, type = PhoneTask.Kind.QUESTION, owner = "you"), task(5, projectIds = emptyList()), task(6, projectIds = listOf("p2", "p3")),
        )
        val counts = TaskFilters.countOpenTasks(pairs(tasks), TaskFilter.fixed + TaskFilter.Project("p3") + TaskFilter.Project("p1"), CLOCK)
        for (f in listOf(TaskFilter.UpNext, TaskFilter.Backlog, TaskFilter.NeedsYou, TaskFilter.NoProject, TaskFilter.Project("p3"))) assertEquals(1, counts[f], f.title)
        // Without projectIds a task is in its projectId.
        assertEquals(4, counts[TaskFilter.Project("p1")])
    }

    private val synced = """
        [{"id":"v_pressing","name":"Pressing","builtin":"pressing","filter":{"all":[]}},
         {"id":"v_high","name":"High","sort":"due","group":"status","layout":"board","filter":{"all":[{"field":"priority","op":"is","values":["high","urgent"]}]}},
         {"id":"v_done","name":"Done","filter":{"all":[{"field":"status","op":"is","values":["done"]}]}},
         {"id":"v_agents","name":"From agents","filter":{"all":[{"field":"addedBy","op":"is","values":["agent"]}]}}]
    """

    @Test fun aSyncedListReplacesTheFixedChips() {
        val views = views(synced)
        assertEquals(TaskFilter.fixed, TaskFilter.listChips(null))
        assertEquals(listOf<TaskFilter>(TaskFilter.All), TaskFilter.listChips(emptyList()))
        assertEquals(listOf("all", "view:v_pressing", "view:v_high", "view:v_done", "view:v_agents"), TaskFilter.listChips(views).map { it.storageKey })
        assertEquals(TaskSort.DUE to TaskGroup.STATUS, views[1].sort to views[1].group)
        val tasks = pairs(
            listOf(
                task(1, priority = "urgent"), task(2, priority = "high"), task(3, due = "2026-12-18"),
                task(4, state = PhoneTask.State.DONE, priority = "high"), task(5), task(6, by = "agent"),
            ),
        )
        val counts = TaskFilters.countOpenTasks(tasks, TaskFilter.listChips(views), CLOCK, views)
        // Open tasks only, as every chip counts.
        assertEquals(listOf(5, 2, 2, 0, 1), TaskFilter.listChips(views).map { counts[it] })
        assertFalse(TaskFilter.View("v_gone").matches(task(1), TaskStatus.TODO, CLOCK, views))
    }

    @Test fun aRememberedChipFallsBackWhenTheListChanges() {
        val views = views(synced)
        for (f in TaskFilter.fixed + TaskFilter.Project("p_x:1") + TaskFilter.View("v_high")) assertEquals(f, TaskFilter.of(f.storageKey))
        for (odd in listOf("someday", "project:", "view:", null)) assertEquals(TaskFilter.All, TaskFilter.of(odd))
        assertEquals(TaskFilter.View("v_high"), TaskFilter.View("v_high").resolve(views))
        assertEquals(TaskFilter.All, TaskFilter.View("v_gone").resolve(views))
        assertEquals(TaskFilter.All, TaskFilter.View("v_high").resolve(null))
        assertEquals(TaskFilter.View("v_pressing"), TaskFilter.Pressing.resolve(views))
        assertEquals(TaskFilter.All, TaskFilter.Pressing.resolve(views.drop(1)))
        assertEquals(TaskFilter.Pressing, TaskFilter.Pressing.resolve(null))
        assertEquals(TaskFilter.All to TaskFilter.Backlog, TaskFilter.Backlog.resolve(views) to TaskFilter.Backlog.resolve(null))
        assertEquals(TaskFilter.Project("p1"), TaskFilter.Project("p1").resolve(views))
    }

    @Test fun aViewAskingForDoneOrAgentsTasksShowsThemWhateverTheSwitches() {
        val views = views(synced)
        val off = TaskShow(closed = false, subtaskRows = true, agentAdded = false)
        assertEquals(listOf(off, off, off.copy(closed = true), off.copy(agentAdded = true)), listOf(null, views[1], views[2], views[3]).map(off::applying))
        assertTrue(TaskShow(closed = true).applying(views[1]).closed)
    }

    @Test fun preferencesReadTheSyncedViewsLeniently() {
        fun read(text: String) = UserPrefsSnapshot.read(parseJson(text) as JsonObject)
        val prefs = read("""{"accent":"blue","taskViews":[{"id":"v_a","name":"A","filter":{"all":[]}},{"name":"no id"}],"revs":{"accent":2,"taskViews":3}}""")
        assertEquals(listOf("v_a"), prefs.taskViews?.map { it.id })
        assertEquals("blue" to 3, prefs.accent to prefs.rev("taskViews"))
        assertNull(read("""{"revs":{}}""").taskViews)
        assertEquals(emptyList(), read("""{"taskViews":[],"revs":{}}""").taskViews)
    }

    @Test fun searchFindsEveryWordAnywhere() {
        val t = task(1, "Compare SQLite and plain files").copy(details = "Time a search at the café", tags = listOf("storage"))
        for (q in listOf("sqlite TIME", "storage", "  ", "cafe")) assertTrue(TaskFilters.matchesSearch(t, q), q)
        assertFalse(TaskFilters.matchesSearch(t, "sqlite postgres"))
    }

    // List

    private fun hoursAgo(h: Long) = Instant.parse("2026-12-17T12:00:00Z").minusSeconds(h * 3600).toString()

    @Test fun opensOnOpenTasksTheOneAddedLastFirst() {
        val tasks = listOf(task(1, "old", added = hoursAgo(48)), task(2, "fresh", added = hoursAgo(1)), task(3, "done", PhoneTask.State.DONE, added = hoursAgo(0)))
        assertEquals(listOf("fresh", "old"), titles(lines(tasks)))
        assertEquals(listOf("done", "fresh", "old"), titles(lines(tasks, TaskShow(closed = true))))
        assertEquals(listOf("old", "fresh"), titles(lines(tasks, sort = TaskSort.OLDEST)))
    }

    @Test fun subtasksFoldIntoTheirParentWithADoneCountUnlessOneNeedsYou() {
        val tasks = listOf(
            task(1, "parent", added = hoursAgo(0)), task(2, "a", PhoneTask.State.DONE, parent = 1), task(3, "b", parent = 1),
            task(4, "gone", PhoneTask.State.DROPPED, parent = 1), task(5, "asks", type = PhoneTask.Kind.QUESTION, parent = 1),
        )
        val folded = lines(tasks)
        assertEquals(listOf("parent", "asks"), titles(folded))
        assertEquals(SubtaskCount(1, 3), folded[0].subtasks)
        val flat = lines(tasks, TaskShow(subtaskRows = true))
        assertEquals(setOf("parent", "b", "asks"), titles(flat).toSet())
        assertNull(flat.first { it.task.title == "parent" }.subtasks)
    }

    @Test fun theAgentSwitchHidesWhatAgentsAndTheLibrarianAdded() {
        val tasks = listOf(task(1, "mine"), task(2, "agents", by = "agent"), task(3, "librarians", by = "librarian"))
        assertEquals(3, lines(tasks).size)
        assertEquals(listOf("mine"), titles(lines(tasks, TaskShow(agentAdded = false))))
    }

    @Test fun priorityAndDueSortsPutTheUnsetOnesLast() {
        val none = task(1, "none", added = hoursAgo(0))
        assertEquals(listOf("urgent", "low", "none"), titles(lines(listOf(none, task(2, "low", priority = "low"), task(3, "urgent", priority = "urgent")), sort = TaskSort.PRIORITY)))
        assertEquals(listOf("soon", "later", "none"), titles(lines(listOf(none, task(4, "later", due = "2026-12-30"), task(5, "soon", due = "2026-12-20")), sort = TaskSort.DUE)))
        assertEquals(listOf("b", "a"), titles(lines(listOf(task(6, "a", added = hoursAgo(1), changed = hoursAgo(1)), task(7, "b", added = hoursAgo(9), changed = hoursAgo(0))), sort = TaskSort.CHANGED)))
    }

    @Test fun headingsFollowTheMac() {
        val byStatus = lines(listOf(task(1, "backlog", list = "Backlog"), task(2, "doing", PhoneTask.State.DOING), task(3, "question", type = PhoneTask.Kind.QUESTION)))
        assertEquals(listOf("Needs you", "In progress", "Backlog"), TaskView.sections(byStatus, TaskGroup.STATUS, emptyList()).map { it.title })
        val both = task(1, "both", projectIds = listOf("p1", "p2"))
        val s = TaskView.sections(
            lines(listOf(both, task(2, "loose", projectId = "unfiled"), task(3, "stray", projectId = "p9"))), TaskGroup.PROJECT, listOf(ProjectName("p1", "One"), ProjectName("p2", "Two")),
        )
        assertEquals(listOf("One" to listOf("both"), "Two" to listOf("both"), "p9" to listOf("stray"), "No project" to listOf("loose")), s.map { it.title to titles(it.lines) })
    }

    @Test fun unfoldingShowsSubtasksWithUntouchedAgentOnesSunkIntoOneQuietLine() {
        val now = Instant.parse("2026-12-17T12:00:00Z")
        val all = pairs(
            listOf(
                task(1, "parent"), task(3, "live", parent = 1, by = "agent", added = hoursAgo(1)), task(2, "finished", PhoneTask.State.DONE, parent = 1),
                task(4, "stale", parent = 1, by = "agent", added = hoursAgo(20 * 24)),
            ),
        )
        val kids = TaskView.Kids(all)
        val lines = TaskView.lines(all, kids, TaskShow(), TaskSort.ADDED)
        fun shape(vararg unfolded: String) = TaskView.rows(lines, kids, unfolded.toSet(), TaskShow(), now).map {
            when (it) {
                is TaskViewRow.Task -> "${it.line.task.title}@${it.depth}${it.open?.let { o -> if (o) " open" else " shut" } ?: ""}${if (it.quiet) " dim" else ""}"
                is TaskViewRow.Quiet -> "quiet ${it.count}@${it.depth}"
            }
        }
        assertEquals(listOf("parent@0 shut"), shape())
        assertEquals(listOf("parent@0 open", "live@1", "finished@1", "quiet 1@1"), shape("k1"))
        assertEquals(listOf("parent@0 open", "live@1", "finished@1", "quiet 1@1", "stale@1 dim"), shape("k1", TaskView.quietKey("k1")))
        // Tasks nested in a ring stop unfolding rather than going round for good.
        val ring = pairs(listOf(task(1, parent = 2), task(2, parent = 1)))
        assertTrue(TaskView.rows(listOf(TaskLine(ring[0].task, ring[0].status, SubtaskCount(0, 1))), TaskView.Kids(ring), setOf("k1", "k2"), TaskShow(), now).size < 20)
    }

    // Board

    @Test fun boardColumnsGoInTheMacsOrderAndSkipEmptyOnes() {
        val tasks = listOf(task(1, state = PhoneTask.State.WAITING), task(2, list = "Backlog"), task(3, state = PhoneTask.State.DOING), task(4), task(5, state = PhoneTask.State.DONE))
        assertEquals(listOf("Backlog", "To do", "In progress", "Waiting"), TaskFilters.listBoardColumns(lines(tasks)).map { it.title })
        assertEquals("Done", TaskFilters.listBoardColumns(lines(tasks, TaskShow(closed = true))).last().title)
    }

    // Month

    @Test fun december2026RunsMonday30NovemberToSunday3January() {
        val w = TaskMonth.listWeeks(LocalDate.of(2026, 12, 18))
        assertEquals(listOf(5, LocalDate.of(2026, 11, 30), LocalDate.of(2027, 1, 3)), listOf(w.size, w[0][0], w[4][6]))
        // February 2027 starts on a Monday and has exactly four weeks; August runs Sunday the 1st to Tuesday the 31st.
        assertEquals(4, TaskMonth.listWeeks(LocalDate.of(2027, 2, 10)).size)
        assertEquals(6, TaskMonth.listWeeks(LocalDate.of(2027, 8, 1)).size)
    }

    @Test fun theMonthHasOverdueFromBeforeOnlyOnThisMonthAndSubtasksOnTheirDay() {
        val tasks = listOf(
            task(1, due = "2026-11-20"), // before the grid's first day (30 Nov): from before
            task(2, due = "2026-11-30"), // on the grid: not from before
            task(3, state = PhoneTask.State.DONE, due = "2026-11-01"), task(4), task(5, due = "2026-12-24"),
            task(6, due = "2026-12-26", parent = 5), // a subtask: folded in the list, on its day in the grid
        )
        val every = lines(tasks, TaskShow(closed = true, subtaskRows = true))
        val folded = lines(tasks, TaskShow(closed = true))
        fun numbers(l: List<TaskLine>?) = l?.map { it.task.number }
        val layout = TaskMonth.getLayout(SATURDAY, every, folded, SATURDAY, ZoneOffset.UTC)
        assertEquals(listOf(1), numbers(layout.overdueFromBefore))
        assertEquals(listOf(4), numbers(layout.undated))
        assertEquals(listOf(6), numbers(layout.days[LocalDate.of(2026, 12, 26)]))
        assertEquals(emptyList(), TaskMonth.getLayout(SATURDAY.plusMonths(1), every, folded, SATURDAY, ZoneOffset.UTC).overdueFromBefore)
        // From the 24th: that day, then the later days with tasks.
        assertEquals(listOf(24, 26), layout.listAgenda(LocalDate.of(2026, 12, 24)).map { it.day.dayOfMonth })
        assertEquals(listOf(25, 26), layout.listAgenda(LocalDate.of(2026, 12, 25)).map { it.day.dayOfMonth })
    }

    @Test fun dotsAreLateUrgentTodayThenTheRestAndAtMostThree() {
        fun dots(day: LocalDate, vararg tasks: PhoneTask) = lines(tasks.toList()).let { TaskMonth.getLayout(SATURDAY, it, it, SATURDAY, ZoneOffset.UTC).listDots(day, SATURDAY) }
        val due = SATURDAY.toString()
        assertEquals(listOf(TaskDot.URGENT, TaskDot.TODAY, TaskDot.TODAY), dots(SATURDAY, task(1, due = due), task(2, priority = "urgent", due = due), task(3, due = due), task(4, due = due)))
        assertEquals(listOf(TaskDot.LATE), dots(LocalDate.of(2026, 12, 17), task(5, priority = "urgent", due = "2026-12-17")))
    }

    // Changing a task

    @Test fun editsApplyAtOnceAndClosingStampsIt() {
        val t = task(1, priority = "low", due = "2026-12-20", list = "Backlog")
        val moved = t.applyingEdits(
            TaskStatusPick.UP_NEXT.edits + listOf(TaskEdit.Priority(null), TaskEdit.Due("2026-12-24"), TaskEdit.Projects(listOf("p2")), TaskEdit.Tags(listOf("a"))), CLOCK.now,
        )
        assertEquals(t.copy(list = "Up next", priority = null, due = "2026-12-24", projectIds = listOf("p2"), tags = listOf("a")), moved)
        assertTrue(TaskStatusPick.UP_NEXT.isCurrent(moved) && !TaskStatusPick.TODO.isCurrent(moved))
        val done = t.applyingEdits(TaskEdits.listTickEdits(t), CLOCK.now)
        assertEquals(PhoneTask.State.DONE to "2026-12-19T12:00:00.000Z", done.state to done.closedAt)
        val reopened = done.applyingEdits(TaskEdits.listTickEdits(done), CLOCK.now)
        assertEquals(PhoneTask.State.TODO to null, reopened.state to reopened.closedAt)
        assertTrue(TaskEdits.listTickEdits(t).all { it.isTick } && !TaskEdit.State(PhoneTask.State.DOING).isTick)
    }

    @Test fun convexGetsUpdateTaskWithTheRevAndOnePatchField() = runTest {
        val t = FakeTransport()
        t.mutations = { _, _ -> """{"rev":8}""" }
        val edits = listOf(
            TaskEdit.State(PhoneTask.State.TODO), TaskEdit.ToList(null), TaskEdit.Priority("high"), TaskEdit.Due(null), TaskEdit.Due("2026-12-21"),
            TaskEdit.Projects(listOf("p")), TaskEdit.Tags(emptyList()),
        )
        assertEquals(8, PhoneBackend(t, "tok").updateTask("m", "t", 7, edits))
        val (name, args) = t.calls.last()
        assertEquals("phone:updateTask", name)
        assertEquals("7", args["rev"].toString())
        assertEquals(parseJson("""{"state":"todo","list":null,"priority":"high","due":"2026-12-21","projectIds":["p"],"tags":[]}"""), args["patch"])
        t.mutations = { _, _ -> "null" }
        assertNull(PhoneBackend(t, "tok").updateTask("m", "t", 7, edits))
        assertNull(PhoneBackend(t, "tok").setTaskState("m", "t", 7, done = true))
        assertEquals("\"done\"", t.calls.last().second["state"].toString())
    }

    @Test fun sayingItIsntFinishedSettlesTheRunnersNote() {
        assertEquals("""{"taskClosing":{"taskId":"t1","on":false,"settle":true}}""", ThreadChange.TaskNotFinished("t1").json.toString())
    }

    // The New task box

    @Test fun shortTextIsTheTitleAndLongTextSavesWithARoughOne() {
        assertEquals(CapturedTask("Fix the login bug", null, false), TaskCapture.captured("  Fix the login bug "))
        val said = "I need to register for the Acme drone photo offer so we can make some money from my pics."
        assertEquals(CapturedTask("Register for the Acme drone photo offer", said, true), TaskCapture.captured(said))
        assertEquals("Pick a venue" to true, TaskCapture.captured("Pick a venue\nSomewhere near the station").let { it.title to it.autoTitle })
    }

    @Test fun roughTitlesKeepQuestionsAndFitTheRunnerLimit() {
        assertEquals("Should we move the backups to Postgres?", TaskCapture.roughTitle("Should we move the backups to Postgres? It keeps falling over at night"))
        assertEquals("Look into why the phone app shows the Mac as offline after", TaskCapture.roughTitle("look into why the phone app shows the Mac as offline after three minutes even when it is fine"))
        val emoji = TaskCapture.roughTitle("a" + "🌱".repeat(70))
        assertTrue(emoji.length in 1..TaskCapture.KEEP_AS_TITLE && !emoji.last().isHighSurrogate())
    }

    @Test fun everyChipLeftAloneIsFilledInAndPickedOnesAreSent() = runTest {
        val picks = TaskPicks(priority = TaskChoice.Chosen("high"), projects = TaskChoice.Chosen(listOf("p1")), kind = TaskChoice.Chosen(null))
        val task = TaskCapture.newTask("Fix the login bug", picks)
        assertEquals(NewTask("Fix the login bug", projectIds = listOf("p1"), tags = emptyList(), priority = "high", autoFields = listOf("list", "tags", "due")), task)
        val long = TaskCapture.newTask("Book the van for Saturday. We need it for the market stall tables", TaskPicks())
        assertEquals(listOf("title", "list", "priority", "projects", "tags", "due", "kind"), long.autoFields)
        assertEquals("Book the van for Saturday", long.title)

        val t = FakeTransport()
        t.mutations = { _, _ -> """{"id":"n","number":12,"projectId":"p1","type":"task","title":"Fix the login bug","state":"todo","threadIds":[],"order":1,"rev":1}""" }
        assertEquals(12, PhoneBackend(t, "tok").createTask("mac", task).number)
        assertEquals(setOf("token", "runnerId", "projectId", "projectIds", "tags", "title", "autoFields", "priority"), t.calls.last().second.keys)
        // Before API 153: the title and project alone.
        PhoneBackend(t, "tok").createTask("mac", NewTask("Fix it"))
        assertEquals(setOf("token", "runnerId", "projectId", "projectIds", "title"), t.calls.last().second.keys)
        assertEquals("\"unfiled\"", t.calls.last().second["projectId"].toString())
    }
}
