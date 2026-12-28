package com.mikerosoft.threadbear.android.ui

import androidx.compose.animation.core.Animatable
import androidx.compose.animation.core.tween
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.scrollBy
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyListState
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.foundation.text.InlineTextContent
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.LocalTextStyle
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Surface
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DisposableEffect
import androidx.compose.runtime.compositionLocalOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.layout.onGloballyPositioned
import androidx.compose.ui.layout.positionInWindow
import androidx.compose.ui.semantics.LiveRegionMode
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.liveRegion
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.AnnotatedString
import androidx.compose.ui.text.SpanStyle
import androidx.compose.ui.text.TextLayoutResult
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.buildAnnotatedString
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import com.mikerosoft.threadbear.kit.FindState
import com.mikerosoft.threadbear.kit.OpenAt
import com.mikerosoft.threadbear.kit.SearchWords
import com.mikerosoft.threadbear.kit.ThreadItem
import com.mikerosoft.threadbear.kit.rowOf
import kotlin.math.abs

// A thread opened at a message a search found (OpenAt.kt in the kit), as the
// website's found-message.tsx: the message washed over for a moment, with a
// thin bar beside it that stays and the words searched for marked.

/** The website's hsl(42, 90%, 50%), in light and dark. */
private val FoundColour = Color(0xFFF2AD0D)

/** A text with its marked words, for a row in the search and the message itself. */
fun AnnotatedString.marking(spans: List<IntRange>): AnnotatedString = if (spans.isEmpty()) this else buildAnnotatedString {
    append(this@marking)
    for (span in spans) addStyle(SpanStyle(background = FoundColour.copy(alpha = 0.4f)), span.first, span.last + 1)
}

/**
 * The message the thread was opened at. It says which message that is and
 * where it was last drawn, and moves nothing itself: that's the arrival's
 * (goTo), once.
 */
class FoundMark(val at: OpenAt) {
    /** How strong the wash is: full as the arrival starts, then gone. */
    val wash = Animatable(0f)
    // Where it is in the window, by what drew it. Read by the arrival between
    // frames, never while drawing.
    internal var row: Float? = null
    internal val words = HashMap<Any, Float>()
    /** The first of its marked words, as it can be taller than the screen, or else its top. */
    internal val top get() = words.values.minOrNull() ?: row
}

val LocalFound = compositionLocalOf<FoundMark?> { null }

/** The same, but only inside the message itself, where its words are marked. */
private val LocalFoundHere = compositionLocalOf<FoundMark?> { null }

/** Message [seq]'s own line: with the bar and the wash if it's the one the thread was opened at. */
@Composable
fun FoundLine(seq: Int, content: @Composable () -> Unit) {
    val found = LocalFound.current
    if (found?.at?.seq != seq) return content()
    DisposableEffect(found) { onDispose { found.row = null } }
    Box(
        Modifier.fillMaxWidth().onGloballyPositioned { found.row = it.positionInWindow().y }.drawBehind {
            val out = 10.dp.toPx()
            val bar = 3.dp.toPx()
            val high = 4.dp.toPx()
            drawRoundRect(
                FoundColour.copy(alpha = 0.14f * found.wash.value), Offset(-out, -high), Size(size.width + out * 2, size.height + high * 2), CornerRadius(8.dp.toPx()),
            )
            drawRoundRect(FoundColour, Offset(-out, 0f), Size(bar, size.height), CornerRadius(bar / 2))
        },
    ) { CompositionLocalProvider(LocalFoundHere provides found, content = content) }
}

/** Whether this is drawn in the message the thread was opened at. */
@Composable
fun isFoundHere() = LocalFoundHere.current != null

/** Words somebody said: a plain Text, with the ones searched for marked in the message the thread was opened at. */
@Composable
fun SaidText(
    text: AnnotatedString,
    modifier: Modifier = Modifier,
    style: TextStyle = LocalTextStyle.current,
    color: Color = Color.Unspecified,
    maxLines: Int = Int.MAX_VALUE,
    overflow: TextOverflow = TextOverflow.Clip,
    textAlign: TextAlign? = null,
    inlineContent: Map<String, InlineTextContent> = emptyMap(),
) {
    val found = LocalFoundHere.current
    val spans = remember(text, found) { if (found == null) emptyList() else SearchWords.spans(text.text, found.at.words) }
    if (found == null || spans.isEmpty()) {
        Text(text, modifier, color, style = style, maxLines = maxLines, overflow = overflow, textAlign = textAlign, inlineContent = inlineContent)
        return
    }
    val key = remember { Any() }
    var laid by remember { mutableStateOf<TextLayoutResult?>(null) }
    DisposableEffect(found) { onDispose { found.words -= key } }
    Text(
        remember(text, spans) { text.marking(spans) },
        modifier.onGloballyPositioned { at ->
            laid?.let { found.words[key] = at.positionInWindow().y + it.getLineTop(it.getLineForOffset(spans.first().first)) }
        },
        color, style = style, maxLines = maxLines, overflow = overflow, textAlign = textAlign, inlineContent = inlineContent, onTextLayout = { laid = it },
    )
}

/** Where the arrival puts the message: this far down what shows of the list. */
private const val DOWN = 0.3f
/** Frames it has to stay put for, as the keyboard goes and tall rows get their size, and the most the arrival takes. */
private const val STILL_FRAMES = 20
private const val MOST_FRAMES = 180

/**
 * Moves the list to the message, till it's still, the reader does
 * something, or there's no more room to scroll. [top] and [height] are what
 * shows of the list, in the window. The list is drawn upside down, so
 * scrolling on is towards older messages. False when it has no line of its
 * own to go to, only what came before it.
 */
suspend fun LazyListState.goTo(found: FoundMark, going: () -> Boolean, items: () -> List<ThreadItem>, rowsUnder: () -> Int, top: () -> Float, height: () -> Float): Boolean {
    var still = 0
    for (frame in 0 until MOST_FRAMES) {
        withFrameNanos { }
        if (!going()) return false
        val drawn = found.top
        if (drawn == null) {
            val shown = items()
            val row = shown.rowOf(found.at.seq) ?: continue
            scrollToItem(rowsUnder() + shown.lastIndex - row.index)
            if (!row.own) return false
            continue
        }
        val by = top() + height() * DOWN - drawn
        still = if (abs(by) < 1f || abs(scrollBy(by)) < 1f) still + 1 else 0
        if (still >= STILL_FRAMES) break
    }
    return found.top != null
}

/** How many dp of the thread are below what shows, or null when that's more than a list knows. The composer's room counts as shown. */
fun LazyListState.below(density: Density): Float? {
    val shown = layoutInfo.visibleItemsInfo
    // Not drawn yet: as it was left.
    val px = if (shown.isEmpty()) firstVisibleItemScrollOffset.takeIf { firstVisibleItemIndex == 0 } else shown.firstOrNull { it.index == 0 }?.let { -it.offset }
    return px?.let { with(density) { it.toDp().value } }
}

/** The wash over the message, fading. Gone at once with animations off; the bar stays either way. */
suspend fun FoundMark.fade() {
    wash.snapTo(1f)
    wash.animateTo(0f, tween(4000))
}

/** Over the top of the thread while it looks for the message, or once it couldn't be found, with what to do about it. */
@Composable
fun FindingPill(state: FindState, modifier: Modifier = Modifier, again: () -> Unit, close: () -> Unit) {
    val says = state.says ?: return
    val colors = MaterialTheme.colorScheme
    Floating(modifier) {
        Row(Modifier.padding(start = 14.dp, end = if (state == FindState.FINDING) 14.dp else 4.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
            if (state == FindState.FINDING) {
                CircularProgressIndicator(Modifier.size(14.dp), strokeWidth = 1.5.dp, color = colors.onSurfaceVariant)
                Spacer(Modifier.width(8.dp))
            }
            Text(says, Modifier.weight(1f, fill = false).padding(vertical = 8.dp), style = MaterialTheme.typography.bodyMedium)
            state.button?.let {
                Text(
                    it, style = MaterialTheme.typography.labelLarge, color = LocalSignals.current.accent,
                    modifier = Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = again).padding(horizontal = 10.dp, vertical = 10.dp),
                )
            }
            if (state != FindState.FINDING) {
                Icon(Line.Close, "Close", Modifier.clip(CircleShape).clickable(role = Role.Button, onClick = close).padding(11.dp).size(18.dp), tint = colors.onSurfaceVariant)
            }
        }
    }
}

/** Back to the newest message, from one a search opened the thread at. */
@Composable
fun LatestPill(modifier: Modifier = Modifier, go: () -> Unit) = Floating(modifier) {
    Row(Modifier.clickable(role = Role.Button, onClick = go).padding(start = 12.dp, end = 14.dp).heightIn(min = 40.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(Line.ChevronDown, null, Modifier.size(16.dp), tint = MaterialTheme.colorScheme.onSurfaceVariant)
        Spacer(Modifier.width(6.dp))
        Text("Go to latest", style = MaterialTheme.typography.labelLarge)
    }
}

@Composable
private fun Floating(modifier: Modifier, content: @Composable () -> Unit) {
    val colors = MaterialTheme.colorScheme
    // Round ends, that don't cut into two or three lines of large text.
    val shape = RoundedCornerShape(20.dp)
    Surface(modifier.border(1.dp, colors.outline, shape), shape, colors.surfaceContainerHigh, shadowElevation = 4.dp, content = content)
}

/** How something stands, for a screen reader: one place that's always there, whose words change. */
@Composable
fun Status(words: String, modifier: Modifier = Modifier) {
    Box(modifier.size(1.dp).semantics { contentDescription = words; liveRegion = LiveRegionMode.Polite })
}
