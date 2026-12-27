package com.mikerosoft.threadbear.android.ui

import androidx.activity.compose.BackHandler
import androidx.compose.animation.core.animate
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.horizontalScroll
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.imePadding
import androidx.compose.foundation.layout.navigationBarsPadding
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.statusBarsPadding
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.BasicTextField
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.DropdownMenu
import androidx.compose.material3.DropdownMenuItem
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalContentColor
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.SideEffect
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableFloatStateOf
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.rememberCoroutineScope
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.alpha
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.clipToBounds
import androidx.compose.ui.focus.onFocusChanged
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.SolidColor
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.graphics.vector.ImageVector
import androidx.compose.ui.input.pointer.PointerEventPass
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.input.pointer.positionChange
import androidx.compose.ui.layout.onSizeChanged
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalViewConfiguration
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.heading
import androidx.compose.ui.semantics.selected
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextRange
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.input.TextFieldValue
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.text.withStyle
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.LifecycleEventObserver
import androidx.lifecycle.compose.LocalLifecycleOwner
import com.mikerosoft.threadbear.kit.DesignReviewDraft
import com.mikerosoft.threadbear.kit.DrawnMark
import com.mikerosoft.threadbear.kit.MessageImage
import com.mikerosoft.threadbear.kit.PageSwipe
import com.mikerosoft.threadbear.kit.PhoneDesignReview
import com.mikerosoft.threadbear.kit.ReviewReply
import com.mikerosoft.threadbear.kit.WPoint
import com.mikerosoft.threadbear.kit.WRect
import kotlin.coroutines.cancellation.CancellationException
import kotlin.math.abs
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch

/** The longest side a still is decoded at: sharp at a phone's width, and enough to cut a mark's part from. */
const val REVIEW_STILL_PIXELS = 1800

enum class ReviewTool(val kind: String, val title: String, val hint: String, val icon: ImageVector) {
    CIRCLE("circle", "Circle", "Drag round part of a picture to circle it.", Line.Circle),
    HIGHLIGHT("highlight", "Highlight", "Drag over part of a picture to highlight it.", Line.Highlighter),
    PIN("pin", "Pin", "Tap a picture to drop a pin.", Line.Pin),
}

/** What's on show and being drawn, held outside composition so the gesture loops read it live. */
class ReviewPaneState(private val scope: CoroutineScope, val playback: ReviewPlayback) {
    var option by mutableIntStateOf(0)
        private set
    /** Whether the agent's marks are drawn all the time, or only the one whose note was tapped. */
    var marksOn by mutableStateOf(true)
        private set
    /** With the marks off, the note tapped: its shot and its place in the shot's marks. */
    var shownMark by mutableStateOf<Pair<Int, Int>?>(null)
        private set
    var tool by mutableStateOf<ReviewTool?>(null)
        private set
    /** The shot being drawn on, and the drawing so far, in dp on its picture. */
    var drawing by mutableStateOf<Pair<Int, List<WPoint>>?>(null)
    var markLimitHit by mutableStateOf(false)
    var reply by mutableStateOf(TextFieldValue())
        private set
    var replyFocused by mutableStateOf(false)
    /** Whether the reply's cursor was put where it is in the words there now, not left over from ones since replaced. */
    private var cursorPlaced = false
    /** A shot a mark's chip asked to see. */
    var wantedShot by mutableStateOf<ShotKey?>(null)
    /** How far the option on show has been dragged sideways, in pixels; its neighbour shows in the gap. */
    var offset by mutableFloatStateOf(0f)
        private set
    private var settling: Job? = null

    // What the composition last handed over, for the gesture loops.
    var review: PhoneDesignReview? = null
    var draft = DesignReviewDraft()
    var setDraft: (DesignReviewDraft) -> Unit = {}
    var busy = false

    /** Shows an option from its top, with whatever was playing stopped. */
    fun show(index: Int) {
        val target = review?.options?.getOrNull(index) ?: return
        settling?.cancel()
        offset = 0f
        change(index)
        // Nothing can be drawn on a reference, and a tool stops scrolling and swiping.
        if (target.isReference) putToolAway()
    }

    /** A clip stops: its mark's part is cut from the still, not the frame it had got to. */
    fun takeTool(tool: ReviewTool) {
        playback.stop()
        this.tool = tool
    }

    fun putToolAway() {
        tool = null
        drawing = null
    }

    /** The option one step on or back, a question at a time. */
    private fun beside(step: Int): Int? = review?.optionBeside(option, step)

    /** The option in the gap a drag has opened, and which side of this one it's on. */
    val neighbour: Pair<Int, Int>?
        get() {
            val side = if (offset < 0) 1 else if (offset > 0) -1 else return null
            return beside(side)?.let { it to side }
        }

    private fun change(index: Int) {
        if (index == option) return
        playback.stop()
        shownMark = null
        option = index
        optionId = review?.options?.getOrNull(index)?.id
    }

    private var optionId: String? = null

    /** The review's options as first read, or changed by a reload: still on the same one, if it's there, with nothing kept that was said of a shot by its place. */
    fun optionsChanged(review: PhoneDesignReview) {
        playback.reset()
        settling?.cancel()
        offset = 0f
        shownMark = null
        drawing = null
        wantedShot = null
        val same = review.options.indexOfFirst { it.id == optionId }
        option = if (same >= 0) same else review.steps.firstOrNull() ?: 0
        optionId = review.options.getOrNull(option)?.id
    }

    /** Typing, or moving the cursor. */
    fun editReply(value: TextFieldValue) {
        reply = value
        cursorPlaced = true
    }

    /** The draft's reply was changed by something else, a reload say. */
    fun replaceReply(text: String) {
        if (reply.text == text) return
        reply = TextFieldValue(text, TextRange(text.length))
        cursorPlaced = false
    }

    fun toggleMarks() {
        marksOn = !marksOn
        shownMark = null
    }

    fun toggleMark(shot: Int, mark: Int) {
        shownMark = (shot to mark).takeIf { it != shownMark }
    }

    /** A finger has the option again: where it is now is where the drag starts. */
    fun holdDrag(): Float {
        settling?.cancel()
        return offset
    }

    /** Follows the finger, stiffly where there's no option that way. */
    fun dragTo(x: Float) {
        offset = if (beside(if (x < 0) 1 else -1) != null) x else x / 4
    }

    /** Let go: on to the neighbour if it was dragged past `line`, or back, as it always is when the touch was taken away. */
    fun endDrag(line: Float, width: Float, lifted: Boolean) {
        val next = neighbour?.first
        if (lifted && abs(offset) >= line && next != null) {
            offset += if (offset < 0) width else -width
            change(next)
        }
        settling = scope.launch { animate(offset, 0f) { v, _ -> offset = v } }
    }

    /** A finished drawing becomes a mark, with its "[Mark n]" in the reply, and the tool is put away. */
    fun finishDrawing(shot: Int, points: List<WPoint>, picture: WRect, tool: ReviewTool) {
        val on = review?.options?.getOrNull(option) ?: return
        if (busy || on.isReference) return
        val drawn = DrawnMark.from(tool.kind, points, picture, MARKER / 2) ?: return
        putToolAway()
        val (added, mark) = draft.addingMark(drawn.kind, on.id, shot, drawn.box, drawn.path) ?: run {
            markLimitHit = true
            return
        }
        // Mark goes from the top bar with the last one, so say why.
        markLimitHit = added.nextMarkNumber == null
        setDraft(insertToken(added, mark.token))
    }

    /** At the reply's cursor while it's being typed in, else on the end. */
    private fun insertToken(d: DesignReviewDraft, token: String): DesignReviewDraft {
        val text = d.reply ?: ""
        val sel = reply.selection.takeIf { replyFocused && cursorPlaced && reply.text == text }
        val (out, cursor) = ReviewReply.insert(text, token, sel?.min, sel?.max)
        reply = TextFieldValue(out, TextRange(cursor))
        cursorPlaced = true
        return d.copy(reply = out)
    }

    companion object {
        /** The phone's own pen and marker, in dp. */
        const val PEN = 3f
        const val MARKER = 22f
    }
}

/**
 * A design review as the desktop's pane shows it (web/src/review-pane-host.tsx,
 * desktop/gpui/src/review_window/pane.rs): one option at a time down the
 * screen at full width, its pictures with the agent's marks on them and the
 * notes under each. A swipe sideways or a thumbnail changes option. A review
 * with several questions is answered a question at a time along the bottom,
 * and sent once each has an answer.
 */
@Composable
fun ReviewPane(
    review: PhoneDesignReview,
    draft: DesignReviewDraft,
    setDraft: (DesignReviewDraft) -> Unit,
    /** The stills' and media's addresses by src, only ones the phone may load. */
    pictures: Map<String, MessageImage>,
    canMark: Boolean,
    sending: Boolean,
    loading: Boolean,
    problem: String?,
    close: () -> Unit,
    allReviews: () -> Unit,
    reload: () -> Unit,
    send: () -> Unit,
) {
    val context = LocalContext.current
    val scope = rememberCoroutineScope()
    val state = remember(review.id) { ReviewPaneState(scope, ReviewPlayback(context.applicationContext, scope)) }
    val busy = sending || loading
    state.review = review
    state.draft = draft
    state.setDraft = setDraft
    state.busy = busy
    LaunchedEffect(state, review.options) { state.optionsChanged(review) }

    val stills = remember { ReviewStills() }
    stills.pictures = pictures
    LoadStills(review, state.option, pictures, stills)

    val option = review.options.getOrNull(state.option)
    val roomForMark = canMark && review.pending && draft.nextMarkNumber != null
    // Only with something to draw on: a tool stops scrolling and swiping.
    val markable = roomForMark && option != null && !option.isReference && option.shots.any { stills.picture(it) != null }
    LaunchedEffect(busy) { if (busy) state.drawing = null }
    LaunchedEffect(markable) { if (!markable) state.putToolAway() }
    LaunchedEffect(roomForMark) { if (roomForMark) state.markLimitHit = false }
    // The reply as the draft has it, when something other than typing changed
    // it. As this composition lands, not in an effect that starts later: by
    // then more may have been typed, and the older words would replace it.
    SideEffect { state.replaceReply(draft.reply ?: "") }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    DisposableEffect(lifecycle, state) {
        val watch = LifecycleEventObserver { _, e -> if (e == Lifecycle.Event.ON_STOP) state.playback.stop() }
        lifecycle.addObserver(watch)
        onDispose {
            lifecycle.removeObserver(watch)
            state.playback.stop()
        }
    }
    BackHandler(enabled = state.tool != null) { state.putToolAway() }

    val colors = MaterialTheme.colorScheme
    Column(Modifier.fillMaxSize().background(colors.background)) {
        TopBar(review, state, markable, busy, loading, close, allReviews, reload)
        MarkHint(state)
        // A dialog's own content has no Surface to say what colour its words are.
        CompositionLocalProvider(LocalLinksOn provides false, LocalContentColor provides colors.onBackground) {
            Stage(review, draft, state, pictures, stills, Modifier.weight(1f))
        }
        Footer(review, draft, setDraft, state, stills, busy, sending, problem, reload, send)
    }
}

/** The stills decoded, each good only for the address it came from: a reload can put another picture under the same name. */
private class ReviewStills {
    var pictures by mutableStateOf(emptyMap<String, MessageImage>())
    private val loaded = mutableStateMapOf<String, Pair<String, LoadedPicture?>>()

    fun picture(shot: PhoneDesignReview.Shot?): LoadedPicture? = result(shot)?.second
    fun hasFailed(shot: PhoneDesignReview.Shot): Boolean = result(shot)?.let { it.second == null } == true

    private fun result(shot: PhoneDesignReview.Shot?) =
        shot?.takeIf { it.preview != false }?.let { loaded[it.src] }?.takeIf { it.first == pictures[shot.src]?.url }

    /** Null: it couldn't be loaded. */
    fun put(src: String, url: String, picture: LoadedPicture?) {
        loaded[src] = url to picture
    }

    fun letGo(src: String, url: String) {
        if (loaded[src]?.first == url) loaded.remove(src)
    }
}

/**
 * The stills on show and either side of it, and each option's first for its
 * thumbnail. The rest are let go: a review can have a dozen options of a
 * dozen shots, more than a phone has room for decoded.
 */
@Composable
private fun LoadStills(
    review: PhoneDesignReview,
    option: Int,
    pictures: Map<String, MessageImage>,
    stills: ReviewStills,
) {
    val context = LocalContext.current
    val near = setOf(option, review.optionBeside(option, 1), review.optionBeside(option, -1))
    val wanted = review.options.flatMapIndexed { i, o -> if (i in near) o.shots else o.shots.take(1) }
        .filter { it.preview != false }.map { it.src }.distinct()
    for (src in wanted) {
        val url = pictures[src]?.url ?: continue
        key(src, url) {
            LaunchedEffect(Unit) {
                try {
                    stills.put(src, url, PictureLoader.picture(context, url, REVIEW_STILL_PIXELS))
                } catch (e: CancellationException) {
                    throw e
                } catch (_: Exception) {
                    stills.put(src, url, null)
                }
            }
            DisposableEffect(Unit) { onDispose { stills.letGo(src, url) } }
        }
    }
}

// MARK: - The option on show

@Composable
private fun Stage(
    review: PhoneDesignReview,
    draft: DesignReviewDraft,
    state: ReviewPaneState,
    pictures: Map<String, MessageImage>,
    stills: ReviewStills,
    modifier: Modifier,
) {
    val slop = LocalViewConfiguration.current.touchSlop
    var width by remember { mutableIntStateOf(0) }
    Box(
        modifier.fillMaxWidth().clipToBounds().onSizeChanged { width = it.width }
            .pointerInput(state) { swipeBetweenOptions(state, slop) },
    ) {
        // Derived, so a drag moves the pages without composing them again.
        val neighbour by remember(state, review) { derivedStateOf { state.neighbour } }
        for ((index, side) in listOfNotNull(state.option to 0, neighbour)) {
            val option = review.options.getOrNull(index) ?: continue
            // Its own page each time it comes on show, so it opens at its top.
            key(option.id) {
                Column(
                    Modifier.fillMaxSize()
                        .graphicsLayer { translationX = state.offset + side * width }
                        .verticalScroll(rememberScrollState(), enabled = state.tool == null)
                        .padding(start = 16.dp, end = 16.dp, top = 4.dp, bottom = 20.dp),
                ) {
                    if (index == review.steps.first()) review.note?.takeIf { it.isNotBlank() }?.let {
                        MarkdownText(it, Modifier.padding(bottom = 16.dp), selectable = false)
                    }
                    OptionTitle(review, option)
                    option.shots.forEachIndexed { i, shot ->
                        key(i, shot.src) { ReviewShot(ShotKey(index, i), option, shot, draft, state, pictures, stills.picture(shot), stills.hasFailed(shot)) }
                        if (i == 0) option.words?.let { NoteText(it) }
                    }
                    if (option.shots.isEmpty()) option.words?.let { NoteText(it) }
                }
            }
        }
    }
}

@Composable
fun NoteText(text: String) = MarkdownText(text, Modifier.padding(top = 10.dp), selectable = false)

@Composable
private fun OptionTitle(review: PhoneDesignReview, option: PhoneDesignReview.Option) {
    val colors = MaterialTheme.colorScheme
    Text(option.name, style = MaterialTheme.typography.titleLarge, color = colors.onBackground, modifier = Modifier.semantics { heading() })
    val recommended = review.isRecommended(option)
    if (!recommended && !option.isReference) return
    Row(Modifier.padding(top = 2.dp), verticalAlignment = Alignment.CenterVertically, horizontalArrangement = Arrangement.spacedBy(5.dp)) {
        if (recommended) Icon(Line.StarFilled, null, Modifier.size(13.dp), tint = ReviewInk.star)
        Text(if (recommended) "Recommended" else "Reference", style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant)
    }
}

/**
 * A drag that's clearly sideways goes to the next option or back, following
 * the finger, as [PageSwipes] reads one: anything a scroll under the finger
 * has taken stays the scroll's. Nothing while a mark's being drawn.
 */
private suspend fun PointerInputScope.swipeBetweenOptions(state: ReviewPaneState, slop: Float) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false, pass = PointerEventPass.Main)
        if (state.tool != null) return@awaitEachGesture
        var dx = 0f
        var dy = 0f
        var from = 0f
        var going = false
        var lifted = false
        try {
            while (true) {
                val event = awaitPointerEvent(PointerEventPass.Main)
                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                if (!change.pressed) {
                    // One the system took away comes as a lift already used.
                    lifted = !change.isConsumed
                    change.consume()
                    break
                }
                // Taken by something under the finger: theirs.
                if (!going && change.isConsumed) break
                val d = change.positionChange()
                dx += d.x
                dy += d.y
                if (!going) {
                    if (abs(dx) < slop && abs(dy) < slop) continue
                    if (!PageSwipe.isSideways(dx, dy)) break
                    going = true
                    from = state.holdDrag()
                }
                change.consume()
                state.dragTo(from + dx)
            }
        } finally {
            if (going) state.endDrag(line = 60.dp.toPx(), width = size.width.toFloat(), lifted = lifted)
        }
    }
}

// MARK: - Along the top

@Composable
private fun RoundButton(icon: ImageVector, label: String, onClick: () -> Unit, enabled: Boolean = true, tint: Color = MaterialTheme.colorScheme.onSurface) {
    Box(
        Modifier.size(44.dp).clip(CircleShape).clickable(enabled = enabled, onClickLabel = label, role = Role.Button, onClick = onClick),
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(38.dp).clip(CircleShape).background(MaterialTheme.colorScheme.surfaceContainerHigh), contentAlignment = Alignment.Center) {
            Icon(icon, label, Modifier.size(18.dp).alpha(if (enabled) 1f else 0.35f), tint = tint)
        }
    }
}

/** Close, the title with its menu, Mark, and the pen that shows or hides the agent's marks. */
@Composable
private fun TopBar(
    review: PhoneDesignReview,
    state: ReviewPaneState,
    markable: Boolean,
    busy: Boolean,
    loading: Boolean,
    close: () -> Unit,
    allReviews: () -> Unit,
    reload: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    var menu by remember { mutableStateOf(false) }
    var marking by remember { mutableStateOf(false) }
    Row(Modifier.fillMaxWidth().statusBarsPadding().padding(horizontal = 10.dp, vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        RoundButton(Line.Close, "Close", close)
        // Balances the second button, so the title stays in the middle.
        if (markable) Spacer(Modifier.width(44.dp))
        Box(Modifier.weight(1f), contentAlignment = Alignment.Center) {
            Row(
                Modifier.clip(RoundedCornerShape(8.dp)).clickable(onClickLabel = "All reviews, reload") { menu = true }.heightIn(min = 44.dp).padding(horizontal = 6.dp),
                verticalAlignment = Alignment.CenterVertically,
                horizontalArrangement = Arrangement.spacedBy(4.dp),
            ) {
                Text(
                    review.title, style = MaterialTheme.typography.titleMedium, fontWeight = FontWeight.SemiBold, color = colors.onBackground,
                    maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f, fill = false),
                )
                if (loading) CircularProgressIndicator(Modifier.size(12.dp), strokeWidth = 1.5.dp, color = colors.onSurfaceVariant)
                else Icon(Line.ChevronDown, null, Modifier.size(14.dp), tint = colors.onSurfaceVariant)
            }
            DropdownMenu(expanded = menu, onDismissRequest = { menu = false }) {
                DropdownMenuItem(text = { Text("All reviews") }, leadingIcon = { Icon(Line.Layers, null, Modifier.size(18.dp)) }, enabled = !busy, onClick = { menu = false; allReviews() })
                DropdownMenuItem(text = { Text("Reload review") }, leadingIcon = { Icon(Line.Reload, null, Modifier.size(18.dp)) }, enabled = !busy, onClick = { menu = false; reload() })
            }
        }
        if (markable) Box {
            val tool = state.tool
            if (tool != null) {
                RoundButton(tool.icon, "Stop marking", state::putToolAway, tint = LocalSignals.current.accent)
            } else {
                RoundButton(Line.Highlighter, "Mark a picture", { marking = true }, enabled = !busy)
            }
            DropdownMenu(expanded = marking, onDismissRequest = { marking = false }) {
                for (t in ReviewTool.entries) {
                    DropdownMenuItem(text = { Text(t.title) }, leadingIcon = { Icon(t.icon, null, Modifier.size(18.dp)) }, onClick = {
                        marking = false
                        state.takeTool(t)
                    })
                }
            }
        }
        RoundButton(
            Line.Pencil, if (state.marksOn) "Hide the agent's marks" else "Show the agent's marks", state::toggleMarks,
            tint = if (state.marksOn) ReviewInk.yellow else colors.onSurfaceVariant,
        )
    }
}

/** What the tool in hand wants, or why there's none. */
@Composable
private fun MarkHint(state: ReviewPaneState) {
    val words = state.tool?.hint ?: if (state.markLimitHit) "That's the most marks one answer can have." else return
    Text(
        words, style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant, textAlign = TextAlign.Center,
        modifier = Modifier.fillMaxWidth().padding(start = 16.dp, end = 16.dp, bottom = 8.dp),
    )
}

// MARK: - Along the bottom

/** The problem line, the question on show, its options, the phone's marks, the reply and Send. */
@Composable
private fun Footer(
    review: PhoneDesignReview,
    draft: DesignReviewDraft,
    setDraft: (DesignReviewDraft) -> Unit,
    state: ReviewPaneState,
    stills: ReviewStills,
    busy: Boolean,
    sending: Boolean,
    problem: String?,
    reload: () -> Unit,
    send: () -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val typing = WindowInsets.ime.getBottom(LocalDensity.current) > 0
    Column(Modifier.fillMaxWidth().background(colors.surfaceContainerLow)) {
        HorizontalDivider(color = colors.outlineVariant)
        Column(
            Modifier.fillMaxWidth().navigationBarsPadding().imePadding().padding(top = 8.dp, bottom = 8.dp),
            verticalArrangement = Arrangement.spacedBy(8.dp),
        ) {
            if (problem != null) {
                Row(Modifier.padding(start = 14.dp, end = 6.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text(problem, color = colors.error, style = MaterialTheme.typography.bodyMedium, modifier = Modifier.weight(1f))
                    Box(
                        Modifier.clip(RoundedCornerShape(8.dp)).clickable(enabled = !busy, onClick = reload).heightIn(min = 44.dp).padding(horizontal = 8.dp),
                        contentAlignment = Alignment.Center,
                    ) { Text("Reload", style = MaterialTheme.typography.bodyMedium, fontWeight = FontWeight.SemiBold, color = if (busy) colors.onSurfaceVariant else colors.onSurface) }
                }
            }
            // Out of the keyboard's way, so the picture being written about still shows.
            if (!typing) {
                if (review.asksSeveral) QuestionRow(review, draft, setDraft, state, busy)
                OptionStrip(review, draft, setDraft, state, stills, busy)
            }
            Chips(review, draft, setDraft, state, busy)
            if (review.pending) {
                Row(Modifier.padding(horizontal = 14.dp), verticalAlignment = Alignment.Bottom, horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                    ReplyBox(if (review.asksSeveral) "Add a note for the agent" else "Add a reply", draft, setDraft, state, busy, Modifier.weight(1f))
                    SendButton(draft.sendLabel(review, sending), !busy && draft.canSend(review), sending, send)
                }
            } else {
                Text(
                    "This review is ${review.status}. Answer it on the Mac if it's still open there.",
                    style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant, modifier = Modifier.padding(horizontal = 14.dp),
                )
            }
        }
    }
}

/** The question on show and its answer, a button for each question, and what else can be said to it. */
@Composable
private fun QuestionRow(review: PhoneDesignReview, draft: DesignReviewDraft, setDraft: (DesignReviewDraft) -> Unit, state: ReviewPaneState, busy: Boolean) {
    val colors = MaterialTheme.colorScheme
    val question = review.options.getOrNull(state.option)?.question
    val answer = question?.let { draft.answer(it, review) }
    Row(Modifier.padding(start = 14.dp, end = 4.dp), verticalAlignment = Alignment.CenterVertically) {
        Text(
            buildAnnotatedString {
                if (question != null) {
                    withStyle(SpanStyle(fontWeight = FontWeight.SemiBold, color = colors.onSurface)) { append(question) }
                    append("  ")
                    append(answer?.words ?: if (review.pending) "Pick one" else "No answer")
                }
            },
            style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant, maxLines = 2, overflow = TextOverflow.Ellipsis, modifier = Modifier.weight(1f),
        )
        Row(Modifier.padding(start = 8.dp).widthIn(max = 176.dp).horizontalScroll(rememberScrollState())) {
            review.questions.forEachIndexed { i, q ->
                key(q) {
                    QuestionButton(i + 1, q, draft.answer(q, review), on = q == question) { state.show(review.options.indexOfFirst { it.question == q }) }
                }
            }
        }
        if (question != null && review.pending && review.perQuestion == true) SkipMenu(question, answer, busy) { how, on -> setDraft(draft.skip(question, how, on, review)) }
        else Spacer(Modifier.width(6.dp))
    }
}

@Composable
private fun QuestionButton(number: Int, question: String, answer: DesignReviewDraft.Answer, on: Boolean, show: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    val view = remember { BringIntoViewRequester() }
    LaunchedEffect(on) { if (on) view.bringIntoView() }
    val answered = answer != DesignReviewDraft.Answer.Open
    val ink = when {
        on -> colors.surface
        answered -> LocalSignals.current.accent
        else -> colors.onSurface
    }
    Box(
        Modifier.bringIntoViewRequester(view).size(44.dp).clip(CircleShape)
            .clickable(onClickLabel = "Show its options", role = Role.Tab, onClick = show)
            .semantics(mergeDescendants = true) {
                selected = on
                contentDescription = "Question $number, $question, ${answer.words ?: "no answer yet"}"
            },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.size(32.dp).clip(CircleShape).background(if (on) colors.onSurface else colors.surfaceContainerHighest), contentAlignment = Alignment.Center) {
            if (answered) Icon(Line.Check, null, Modifier.size(15.dp), tint = ink)
            else Text("$number", style = MaterialTheme.typography.labelSmall, color = ink)
        }
    }
}

/** ⋯ after the question: None of these, or Decide later. Each takes itself back. */
@Composable
private fun SkipMenu(question: String, answer: DesignReviewDraft.Answer?, busy: Boolean, skip: (DesignReviewDraft.Skip, Boolean) -> Unit) {
    var open by remember { mutableStateOf(false) }
    Box {
        Box(
            Modifier.size(44.dp).clip(CircleShape).clickable(enabled = !busy, role = Role.Button) { open = true },
            contentAlignment = Alignment.Center,
        ) { Icon(Line.MoreHoriz, "None of these, or decide later, for $question", Modifier.size(20.dp).alpha(if (busy) 0.35f else 1f), tint = MaterialTheme.colorScheme.onSurfaceVariant) }
        DropdownMenu(expanded = open, onDismissRequest = { open = false }) {
            for ((title, how, its) in listOf(
                Triple("None of these", DesignReviewDraft.Skip.NONE_OF_THESE, DesignReviewDraft.Answer.NoneOfThese),
                Triple("Decide later", DesignReviewDraft.Skip.LATER, DesignReviewDraft.Answer.Later),
            )) {
                val on = answer == its
                DropdownMenuItem(
                    text = { Text(title) },
                    trailingIcon = if (on) ({ Icon(Line.Check, "Chosen", Modifier.size(16.dp)) }) else null,
                    enabled = !busy,
                    onClick = { open = false; skip(how, !on) },
                )
            }
        }
    }
}

/** The question on show's options as thumbnails, or all of them when there's one question or none. */
@Composable
private fun OptionStrip(
    review: PhoneDesignReview,
    draft: DesignReviewDraft,
    setDraft: (DesignReviewDraft) -> Unit,
    state: ReviewPaneState,
    stills: ReviewStills,
    busy: Boolean,
) {
    val question = review.options.getOrNull(state.option)?.question
    val shown = review.options.withIndex().filter { !review.asksSeveral || it.value.question == question }
    // Each question's strip starts at its own beginning.
    key(if (review.asksSeveral) question else null) {
        Row(Modifier.fillMaxWidth().horizontalScroll(rememberScrollState()).padding(horizontal = 10.dp), horizontalArrangement = Arrangement.spacedBy(4.dp)) {
            for ((index, option) in shown) key(option.id) {
                Thumbnail(
                    review, option, stills.picture(option.shots.firstOrNull()), current = index == state.option, picked = option.id in draft.picks, busy = busy,
                    show = { state.show(index) },
                    pick = { setDraft(draft.pick(option, it, review)) },
                )
            }
        }
    }
}

@Composable
private fun Thumbnail(
    review: PhoneDesignReview,
    option: PhoneDesignReview.Option,
    still: LoadedPicture?,
    current: Boolean,
    picked: Boolean,
    busy: Boolean,
    show: () -> Unit,
    pick: (Boolean) -> Unit,
) {
    val colors = MaterialTheme.colorScheme
    val view = remember { BringIntoViewRequester() }
    LaunchedEffect(current) { if (current) view.bringIntoView() }
    val recommended = review.isRecommended(option)
    Box(Modifier.bringIntoViewRequester(view)) {
        Column(
            Modifier.width(112.dp).clip(RoundedCornerShape(12.dp))
                .clickable(onClickLabel = "Show this option", role = Role.Tab, onClick = show)
                .semantics(mergeDescendants = true) {
                    selected = current
                    contentDescription = option.name + (if (recommended) ", recommended" else "") + if (option.isReference) ", reference" else ""
                },
        ) {
            Box(Modifier.border(2.5.dp, if (current) colors.onSurface else Color.Transparent, RoundedCornerShape(12.dp)).padding(4.dp)) {
                ThumbnailPicture(option.shots.firstOrNull(), still, Modifier.fillMaxWidth().heightIn(min = 62.dp, max = 62.dp))
            }
            Text(
                buildAnnotatedString {
                    if (recommended) withStyle(SpanStyle(color = ReviewInk.star)) { append("★ ") }
                    append(option.name)
                },
                style = MaterialTheme.typography.labelSmall, fontWeight = FontWeight.Normal, minLines = 2, maxLines = 2, overflow = TextOverflow.Ellipsis,
                color = if (current) colors.onSurface else colors.onSurfaceVariant, modifier = Modifier.padding(horizontal = 4.dp),
            )
        }
        // A reference is there to compare against, not to pick.
        if (!option.isReference && (review.pending || picked)) {
            Box(
                Modifier.align(Alignment.TopEnd).size(44.dp)
                    .toggleable(picked, enabled = review.pending && !busy, role = Role.Checkbox, onValueChange = pick)
                    .semantics { contentDescription = "Pick ${option.name}" },
                contentAlignment = Alignment.Center,
            ) {
                Box(
                    Modifier.size(24.dp).clip(CircleShape).background(if (picked) LocalSignals.current.accent else Color.Black.copy(alpha = 0.5f))
                        .border(2.dp, Color.White, CircleShape),
                    contentAlignment = Alignment.Center,
                ) { if (picked) Icon(Line.Check, null, Modifier.size(14.dp), tint = Color.White) }
            }
        }
    }
}

/** None of these, where no question's row says it, then each of the phone's marks: its number in its own blue, what it's on, and an x to take it off. */
@Composable
private fun Chips(review: PhoneDesignReview, draft: DesignReviewDraft, setDraft: (DesignReviewDraft) -> Unit, state: ReviewPaneState, busy: Boolean) {
    val marks = draft.marks.orEmpty().sortedBy { it.n }
    val none = draft.saysNone(review)
    if (marks.isEmpty() && !none) return
    val colors = MaterialTheme.colorScheme
    Row(Modifier.horizontalScroll(rememberScrollState()).padding(horizontal = 14.dp), horizontalArrangement = Arrangement.spacedBy(6.dp)) {
        if (none) Row(
            Modifier.clip(RoundedCornerShape(8.dp)).background(colors.surfaceContainerHighest).heightIn(min = 36.dp),
            verticalAlignment = Alignment.CenterVertically,
        ) {
            Text("None of these", style = MaterialTheme.typography.bodyMedium, color = colors.onSurface, modifier = Modifier.padding(start = 10.dp, end = if (review.pending) 2.dp else 10.dp))
            if (review.pending) Box(
                Modifier.size(36.dp).clickable(enabled = !busy, role = Role.Button) { setDraft(draft.takingBackNone()) },
                contentAlignment = Alignment.Center,
            ) { Icon(Line.Close, "Take back None of these", Modifier.size(13.dp).alpha(if (busy) 0.35f else 1f), tint = colors.onSurfaceVariant) }
        }
        for (mark in marks) key(mark.n) {
            val index = review.options.indexOfFirst { it.id == mark.optionId }
            Row(
                Modifier.clip(RoundedCornerShape(8.dp)).background(ReviewInk.mine.copy(alpha = 0.16f)).border(0.5.dp, ReviewInk.mine.copy(alpha = 0.6f), RoundedCornerShape(8.dp)),
                verticalAlignment = Alignment.CenterVertically,
            ) {
                Row(
                    Modifier.clickable(onClickLabel = "Show the marked picture") {
                        if (index >= 0) {
                            state.show(index)
                            state.wantedShot = ShotKey(index, mark.shot)
                        }
                    }.heightIn(min = 36.dp).padding(start = 8.dp, end = 2.dp),
                    verticalAlignment = Alignment.CenterVertically,
                    horizontalArrangement = Arrangement.spacedBy(6.dp),
                ) {
                    Box(Modifier.size(18.dp).clip(CircleShape).background(ReviewInk.mine), contentAlignment = Alignment.Center) {
                        Text("${mark.n}", color = ReviewInk.mineText, fontSize = 10.sp, lineHeight = 12.sp, fontWeight = FontWeight.Bold)
                    }
                    Text(
                        "on ${review.options.getOrNull(index)?.name ?: mark.optionId}", style = MaterialTheme.typography.bodyMedium, color = colors.onSurface,
                        maxLines = 1, overflow = TextOverflow.Ellipsis, modifier = Modifier.widthIn(max = 160.dp),
                    )
                }
                Box(
                    Modifier.size(36.dp).clickable(enabled = !busy, role = Role.Button) { setDraft(draft.removingMark(mark.n)) },
                    contentAlignment = Alignment.Center,
                ) { Icon(Line.Close, "Remove mark ${mark.n}", Modifier.size(13.dp).alpha(if (busy) 0.35f else 1f), tint = colors.onSurfaceVariant) }
            }
        }
    }
}

@Composable
private fun ReplyBox(placeholder: String, draft: DesignReviewDraft, setDraft: (DesignReviewDraft) -> Unit, state: ReviewPaneState, busy: Boolean, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val accent = LocalSignals.current.accent
    val shape = RoundedCornerShape(21.dp)
    BasicTextField(
        value = state.reply,
        onValueChange = {
            state.editReply(it)
            if ((draft.reply ?: "") != it.text) setDraft(draft.copy(reply = it.text.ifEmpty { null }))
        },
        enabled = !busy,
        textStyle = MaterialTheme.typography.bodyLarge.copy(color = colors.onSurface),
        cursorBrush = SolidColor(accent),
        maxLines = 5,
        modifier = modifier.onFocusChanged { state.replyFocused = it.isFocused }.clip(shape).background(colors.background)
            .border(1.dp, if (state.replyFocused) accent else colors.outline, shape).heightIn(min = 42.dp).padding(horizontal = 14.dp, vertical = 9.dp),
        decorationBox = { field ->
            Box(contentAlignment = Alignment.CenterStart) {
                if (state.reply.text.isEmpty()) Text(placeholder, style = MaterialTheme.typography.bodyLarge, color = colors.onSurfaceVariant, maxLines = 1, overflow = TextOverflow.Ellipsis)
                field()
            }
        },
    )
}

@Composable
private fun SendButton(label: String, enabled: Boolean, sending: Boolean, send: () -> Unit) {
    val colors = MaterialTheme.colorScheme
    Row(
        Modifier.heightIn(min = 42.dp).clip(CircleShape).background(if (enabled) LocalSignals.current.accent else colors.surfaceContainerHighest)
            .clickable(enabled = enabled, role = Role.Button, onClick = send).padding(horizontal = 16.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        if (sending) CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 1.5.dp, color = colors.onSurfaceVariant)
        Text(label, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.SemiBold, maxLines = 1, color = if (enabled) Color.White else colors.onSurfaceVariant)
    }
}

/** A mark's shot, asked for by its chip, once its option's page is laid out. */
@Composable
fun ShowWhenWanted(state: ReviewPaneState, shot: ShotKey, view: BringIntoViewRequester) {
    LaunchedEffect(state.wantedShot) {
        if (state.wantedShot != shot) return@LaunchedEffect
        withFrameNanos { }
        withFrameNanos { }
        view.bringIntoView()
        state.wantedShot = null
    }
}
