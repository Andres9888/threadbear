package com.mikerosoft.threadbear.android.ui

import androidx.compose.foundation.ExperimentalFoundationApi
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.combinedClickable
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListScope
import androidx.compose.foundation.lazy.items
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.SwipeToDismissBox
import androidx.compose.material3.SwipeToDismissBoxValue
import androidx.compose.material3.Text
import androidx.compose.material3.rememberSwipeToDismissBoxState
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.rotate
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.style.TextDecoration
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.lifecycle.ViewModel
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import androidx.lifecycle.viewmodel.compose.viewModel
import com.mikerosoft.threadbear.android.AppModel
import com.mikerosoft.threadbear.android.LocalModel
import com.mikerosoft.threadbear.kit.DueTone
import com.mikerosoft.threadbear.kit.InboxTasks
import com.mikerosoft.threadbear.kit.PhoneTask
import com.mikerosoft.threadbear.kit.TaskDates
import com.mikerosoft.threadbear.kit.TaskLine
import com.mikerosoft.threadbear.kit.TaskPair
import com.mikerosoft.threadbear.kit.TaskView
import com.mikerosoft.threadbear.kit.TasksState
import com.mikerosoft.threadbear.kit.TasksStore
import com.mikerosoft.threadbear.kit.showsInInbox
import java.time.Instant
import java.time.ZoneId
import kotlinx.coroutines.delay

// Tasks in the Inbox: the open tasks of the saved views ticked for it on the
// Mac, over its threads (the kit's InboxTasks has the rules). The mark ticks
// one off, a tap opens it, a swipe left ticks it off too, as one puts a
// thread away, and holding it has its menu.

/** Keeps the Inbox's tasks through a rotation and under a thread. */
class InboxTasksViewModel(model: AppModel) : ViewModel() {
    val store: TasksStore = model.newInboxTasksStore()
}

/** What the Inbox's list needs to draw its tasks. */
class InboxTasksRows(val state: TasksState, val actions: TaskActions, val all: Boolean, val showAll: (Boolean) -> Unit) {
    val tasks: List<TaskPair> get() = state.inboxTasks
}

/**
 * Follows the tasks for the Inbox, whose threads are `inbox`, and shows what
 * its rows open. Nobody's tasks are read until a view is ticked.
 */
@Composable
fun rememberInboxTasks(inbox: Set<String>, now: Instant): InboxTasksRows {
    val model = LocalModel.current
    val store = viewModel(key = "inbox-tasks:${model.currentPairingEpoch}") { InboxTasksViewModel(model) }.store
    val state by store.state.collectAsStateWithLifecycle()
    val views by model.taskViews.collectAsStateWithLifecycle()
    val runners by model.runners.collectAsStateWithLifecycle()
    val backend by model.backend.collectAsStateWithLifecycle()
    val runner = if (views.orEmpty().any { it.showsInInbox }) tasksRunners(runners, null).second else null

    val runnerId = runner?.runnerId
    LaunchedEffect(backend, runnerId) {
        val b = backend
        if (b != null && runnerId != null) store.follow(b, runnerId)
    }
    LaunchedEffect(now) { store.refreshDay() }
    val input = tasksInput(runner, inboxThreads = inbox.takeIf { runner != null })
    LaunchedEffect(input) { store.give(input) }

    var openId by rememberSaveable { mutableStateOf<String?>(null) }
    var dueId by rememberSaveable { mutableStateOf<String?>(null) }
    var all by rememberSaveable { mutableStateOf(false) }
    val actions = remember(store) { TaskActions(store, open = { openId = it.id }, showDue = { dueId = it.id }) }
    // Why a change was put back. An open task's sheet says it itself.
    val note = state.editNote
    LaunchedEffect(note) {
        if (note == null) return@LaunchedEffect
        if (openId == null) model.note(note) else delay(6000)
        store.clearEditNote()
    }
    openId?.let { id -> TaskSheet(id, state, actions, show = { openId = it }) { openId = null } }
    dueId?.let { id -> state.tasks[id]?.let { DueSheet(it.task, state.today, store) { dueId = null } } }
    return InboxTasksRows(state, actions, all) { all = it }
}

fun LazyListScope.inboxTaskRows(rows: InboxTasksRows) {
    val (shown, more) = InboxTasks.countShown(rows.tasks.size, rows.all)
    // Keyed apart from the threads, which share the list.
    items(rows.tasks.take(shown), key = { "task:${it.task.id}" }) { InboxTaskRow(it, rows.state, rows.actions, Modifier.animateItem()) }
    if (more == 0 && InboxTasks.countShown(rows.tasks.size, all = false).second == 0) return
    item(key = "task-more") {
        Row(
            Modifier.animateItem().fillMaxWidth().clickable(role = Role.Button) { rows.showAll(more > 0) }
                .heightIn(min = 48.dp).padding(start = 20.dp, end = 16.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            val grey = MaterialTheme.colorScheme.onSurfaceVariant
            Box(Modifier.width(38.dp), contentAlignment = Alignment.Center) {
                Icon(Line.ChevronDown, null, Modifier.size(16.dp).rotate(if (more > 0) 0f else 180f), tint = grey)
            }
            Spacer(Modifier.width(12.dp))
            Text(if (more > 0) "Show $more more tasks" else "Show fewer tasks", style = MaterialTheme.typography.bodyMedium, color = grey)
        }
    }
}

@OptIn(ExperimentalMaterial3Api::class, ExperimentalFoundationApi::class)
@Composable
private fun InboxTaskRow(pair: TaskPair, state: TasksState, actions: TaskActions, modifier: Modifier) {
    val t = pair.task
    val colors = MaterialTheme.colorScheme
    var menu by remember { mutableStateOf(false) }
    val swipe = rememberSwipeToDismissBoxState()
    LaunchedEffect(swipe.currentValue) {
        if (swipe.currentValue != SwipeToDismissBoxValue.EndToStart) return@LaunchedEffect
        actions.store.tick(t)
        swipe.reset()
    }
    Box(modifier) {
        SwipeToDismissBox(
            state = swipe,
            enableDismissFromStartToEnd = false,
            // Ticked already and about to go: another swipe would open it again.
            gesturesEnabled = !t.isClosed,
            backgroundContent = {
                Box(Modifier.fillMaxSize().background(LocalSignals.current.done).padding(horizontal = 24.dp), contentAlignment = Alignment.CenterEnd) {
                    Icon(Line.Check, null, Modifier.size(22.dp), tint = Color.White)
                }
            },
        ) {
            // The mark sits where a thread's tile does, so the titles line up.
            Row(Modifier.fillMaxWidth().background(colors.background).padding(start = 17.dp, end = 16.dp), verticalAlignment = Alignment.CenterVertically) {
                TickButton(t, pair.status, actions.store)
                Column(
                    Modifier.weight(1f).combinedClickable(onLongClick = { menu = true }) { actions.open(t) }
                        .taskSemantics(TaskLine(t, pair.status, pair.needsYou), state, actions) { menu = true }
                        .padding(start = 9.dp, top = 10.dp, bottom = 10.dp),
                ) {
                    Text(
                        t.title, style = MaterialTheme.typography.bodyLarge, maxLines = 1, overflow = TextOverflow.Ellipsis,
                        color = if (t.isClosed) colors.onSurfaceVariant else colors.onSurface,
                        textDecoration = if (t.state == PhoneTask.State.DONE) TextDecoration.LineThrough else null,
                    )
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        val projects = TaskView.memberships(t).joinToString(", ", transform = state::projectTitle).ifEmpty { "No project" }
                        Text(
                            "#${t.number} · $projects", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant,
                            maxLines = 1, overflow = TextOverflow.Ellipsis,
                        )
                        TaskDates.findDueDay(t.due)?.let { TaskDates.getDueLabel(it, state.today) }?.let { due ->
                            Spacer(Modifier.width(8.dp))
                            Text(due.text, style = MaterialTheme.typography.labelMedium, color = dueColor(due.tone, t.isClosed), maxLines = 1)
                        }
                    }
                }
            }
        }
        Box(Modifier.padding(start = 56.dp)) { TaskMenu(t, state, actions, menu) { menu = false } }
    }
}

/** On a thread's row, the task it stands for: "#26 Yesterday", before its place. */
@Composable
fun ThreadTaskTag(held: InboxTasks.Held, now: Instant) {
    val task = held.task
    val due = held.due?.let { TaskDates.getDueLabel(it, now.atZone(ZoneId.systemDefault()).toLocalDate()) }
    val spoken = listOfNotNull("Task ${task.number}", due?.let { if (it.tone == DueTone.LATE) "overdue, ${it.text}" else "due ${it.text}" }).joinToString(", ")
    Row(
        Modifier.clip(RoundedCornerShape(5.dp)).background(MaterialTheme.colorScheme.surfaceContainerHigh).padding(horizontal = 5.dp, vertical = 1.dp)
            .clearAndSetSemantics { contentDescription = spoken },
        horizontalArrangement = Arrangement.spacedBy(4.dp),
    ) {
        Text("#${task.number}", style = MaterialTheme.typography.labelMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, maxLines = 1)
        due?.let { Text(it.text, style = MaterialTheme.typography.labelMedium, color = dueColor(it.tone, false), maxLines = 1) }
    }
}
