package com.mikerosoft.threadbear.android.ui

import android.graphics.SurfaceTexture
import android.view.Surface
import android.view.TextureView
import androidx.compose.foundation.Canvas
import androidx.compose.foundation.Image
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.clickable
import androidx.compose.foundation.gestures.awaitEachGesture
import androidx.compose.foundation.gestures.awaitFirstDown
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxScope
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.aspectRatio
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.relocation.BringIntoViewRequester
import androidx.compose.foundation.relocation.bringIntoViewRequester
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.foundation.shape.RoundedCornerShape
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.Icon
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Rect
import androidx.compose.ui.geometry.RoundRect
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.scale
import androidx.compose.ui.graphics.drawscope.translate
import androidx.compose.ui.input.pointer.PointerInputScope
import androidx.compose.ui.input.pointer.pointerInput
import androidx.compose.ui.layout.ContentScale
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextMeasurer
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.drawText
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.unit.Density
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.compose.ui.viewinterop.AndroidView
import com.mikerosoft.threadbear.kit.DesignReviewDraft
import com.mikerosoft.threadbear.kit.DoodleStroke
import com.mikerosoft.threadbear.kit.MessageImage
import com.mikerosoft.threadbear.kit.PhoneDesignReview
import com.mikerosoft.threadbear.kit.ReviewDoodle
import com.mikerosoft.threadbear.kit.ReviewUserMark
import com.mikerosoft.threadbear.kit.WPoint
import com.mikerosoft.threadbear.kit.WRect
import kotlin.math.abs
import kotlin.math.hypot
import kotlin.math.max

/** One shot of the option on show: its caption, its picture with the marks on it, and the agent's words for it. */
@Composable
fun ReviewShot(
    at: ShotKey,
    option: PhoneDesignReview.Option,
    shot: PhoneDesignReview.Shot,
    draft: DesignReviewDraft,
    state: ReviewPaneState,
    pictures: Map<String, MessageImage>,
    still: LoadedPicture?,
    failed: Boolean,
) {
    val colors = MaterialTheme.colorScheme
    val view = remember { BringIntoViewRequester() }
    ShowWhenWanted(state, at, view)
    val caption = shot.title ?: if (option.shots.size > 1) "${at.shot + 1} of ${option.shots.size}" else null
    Column(Modifier.fillMaxWidth().bringIntoViewRequester(view).padding(top = 12.dp)) {
        if (caption != null) Text(caption, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant, modifier = Modifier.padding(bottom = 8.dp))
        ShotPicture(at, option, shot, caption, draft, state, pictures, still, failed)
        shot.marks.orEmpty().forEachIndexed { i, mark ->
            mark.note?.takeIf { it.isNotBlank() }?.let { note ->
                Row(
                    // With the marks off, its line shows it.
                    Modifier.padding(top = 4.dp).clip(RoundedCornerShape(8.dp))
                        .clickable(enabled = !state.marksOn, onClickLabel = if (state.shownMark == at.shot to i) "Hide its mark" else "Show its mark") { state.toggleMark(at.shot, i) }
                        .padding(vertical = 5.dp),
                    horizontalArrangement = Arrangement.spacedBy(9.dp),
                ) {
                    Box(Modifier.padding(top = 5.dp).size(13.dp).border(2.5.dp, ReviewInk.of(mark.ink), CircleShape))
                    MarkdownText(note, selectable = false)
                }
            }
        }
        shot.note?.takeIf { it.isNotBlank() }?.let { NoteText(it) }
    }
}

/**
 * The still at its own shape, with the marks over it. A tap opens it full
 * screen, or plays and pauses a video or sound in place; with a tool in hand
 * one finger draws on it instead.
 */
@Composable
private fun ShotPicture(
    at: ShotKey,
    option: PhoneDesignReview.Option,
    shot: PhoneDesignReview.Shot,
    caption: String?,
    draft: DesignReviewDraft,
    state: ReviewPaneState,
    pictures: Map<String, MessageImage>,
    still: LoadedPicture?,
    failed: Boolean,
) {
    val colors = MaterialTheme.colorScheme
    val playback = state.playback
    val known = pictures[shot.src]
    val width = known?.width?.takeIf { it > 0 } ?: still?.width ?: 16
    val height = known?.height?.takeIf { it > 0 } ?: still?.height ?: 10
    val shape = RoundedCornerShape(10.dp)
    var fullScreen by remember { mutableStateOf(false) }

    val plays = shot.isVideo || shot.isAudio
    val media = shot.media?.let { pictures[it]?.url }
    val current = playback.current == at
    val playing = current && playback.playing
    val cantPlay = plays && at in playback.failed
    val marked = shot.marks.orEmpty().mapNotNull { it.note }
    val label = listOfNotNull(
        caption ?: option.name,
        when { shot.isVideo -> "video"; shot.isAudio -> "sound"; shot.kind == "page" -> "page"; else -> "picture" },
        marked.takeIf { it.isNotEmpty() }?.joinToString(", ", prefix = "marked: "),
    ).joinToString(", ")
    // A mark's part is cut from the still, so there's nothing to draw on until it's here.
    val tool = state.tool?.takeIf { still != null && !option.isReference }

    Box(
        Modifier.fillMaxWidth().aspectRatio((width.toFloat() / height).coerceAtLeast(0.05f))
            .then(
                when {
                    tool != null -> Modifier.pointerInput(at, tool) { drawMark(state, at.shot, tool) }
                    state.tool != null -> Modifier
                    plays && media != null -> Modifier.clickable(onClickLabel = if (playing) "Pause" else "Play") { playback.toggle(at, media, shot.isVideo) }
                    !plays && still != null -> Modifier.clickable(onClickLabel = "Show it full screen") {
                        playback.stop()
                        fullScreen = true
                    }
                    else -> Modifier
                },
            )
            .semantics { contentDescription = label },
        contentAlignment = Alignment.Center,
    ) {
        Box(Modifier.fillMaxSize().clip(shape).background(colors.surfaceContainerHigh).border(0.5.dp, colors.outline, shape), contentAlignment = Alignment.Center) {
            if (still != null) {
                Image(still.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.FillBounds)
            } else if (plays && media != null && failed) {
                // It can still be played: Play has the middle to itself.
            } else if (shot.preview == false || failed || known == null) {
                val words = when {
                    shot.preview == false -> "No preview on the phone. Open it on the Mac."
                    failed -> "Couldn't load this picture"
                    else -> "The preview is on its way from the Mac."
                }
                Text(words, style = MaterialTheme.typography.bodyMedium, color = colors.onSurfaceVariant, textAlign = TextAlign.Center, modifier = Modifier.padding(24.dp))
            } else {
                CircularProgressIndicator(Modifier.size(18.dp), strokeWidth = 1.5.dp, color = colors.onSurfaceVariant)
            }
            if (current && shot.isVideo) PlayingVideo(playback)
        }
        Marks(at, shot, option, draft, state)
        if (plays) {
            when {
                shot.media == null -> OnMacPill("Open it on the Mac to play it")
                cantPlay -> OnMacPill("Couldn't play it here. Open it on the Mac.")
                media == null -> OnMacPill("On its way from the Mac")
                playback.loading == at -> PlayDisc { CircularProgressIndicator(Modifier.size(24.dp), strokeWidth = 2.dp, color = Color.White) }
                // A playing video has the picture to itself: a tap pauses it.
                !playing || shot.isAudio -> PlayDisc { Icon(if (playing) Line.Pause else Line.Play, null, Modifier.size(24.dp), tint = Color.White) }
            }
            if (current) Box(Modifier.align(Alignment.BottomStart).fillMaxWidth(playback.progress).height(3.dp).background(LocalSignals.current.accent))
        }
    }
    if (fullScreen) {
        if (still != null && known != null) PictureViewer(known.url, caption ?: option.name, still) { fullScreen = false } else fullScreen = false
    }
}

@Composable
private fun PlayDisc(content: @Composable BoxScope.() -> Unit) =
    Box(Modifier.size(56.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.55f)), contentAlignment = Alignment.Center, content = content)

@Composable
private fun BoxScope.OnMacPill(words: String) {
    Row(
        Modifier.align(Alignment.BottomCenter).padding(10.dp).clip(CircleShape).background(Color.Black.copy(alpha = 0.72f)).padding(horizontal = 12.dp, vertical = 6.dp),
        verticalAlignment = Alignment.CenterVertically,
        horizontalArrangement = Arrangement.spacedBy(6.dp),
    ) {
        Icon(Line.Laptop, null, Modifier.size(14.dp), tint = Color.White)
        Text(words, style = MaterialTheme.typography.labelSmall, color = Color.White)
    }
}

/** The playing video's frames, over its still. */
@Composable
private fun PlayingVideo(playback: ReviewPlayback) {
    AndroidView(
        factory = { context ->
            TextureView(context).apply {
                surfaceTextureListener = object : TextureView.SurfaceTextureListener {
                    private var surface: Surface? = null
                    override fun onSurfaceTextureAvailable(st: SurfaceTexture, w: Int, h: Int) {
                        surface = Surface(st).also(playback::attach)
                    }
                    override fun onSurfaceTextureSizeChanged(st: SurfaceTexture, w: Int, h: Int) = Unit
                    override fun onSurfaceTextureDestroyed(st: SurfaceTexture): Boolean {
                        surface?.let(playback::detach)
                        surface = null
                        return true
                    }
                    override fun onSurfaceTextureUpdated(st: SurfaceTexture) = Unit
                }
            }
        },
        modifier = Modifier.fillMaxSize(),
    )
}

/** An option's first picture, cropped to the strip's shape from its top. */
@Composable
fun ThumbnailPicture(shot: PhoneDesignReview.Shot?, still: LoadedPicture?, modifier: Modifier) {
    val colors = MaterialTheme.colorScheme
    val shape = RoundedCornerShape(8.dp)
    Box(modifier.clip(shape).background(colors.surfaceContainerHighest).border(0.5.dp, colors.outline, shape), contentAlignment = Alignment.Center) {
        if (still != null) Image(still.image, null, Modifier.fillMaxSize(), contentScale = ContentScale.Crop, alignment = Alignment.TopCenter)
        else Icon(if (shot?.isVideo == true) Line.Film else if (shot?.isAudio == true) Line.Music else Line.Photo, null, Modifier.size(20.dp), tint = colors.onSurfaceVariant)
    }
}

// MARK: - The marks

/**
 * One finger draws the tool's mark. A second finger, sending starting, or the
 * system taking the touch gives the drawing up.
 */
private suspend fun PointerInputScope.drawMark(state: ReviewPaneState, shot: Int, tool: ReviewTool) {
    awaitEachGesture {
        val down = awaitFirstDown(requireUnconsumed = false)
        if (state.busy) return@awaitEachGesture
        down.consume()
        fun dp(p: Offset) = WPoint(p.x / density, p.y / density)
        var points = listOf(dp(down.position))
        state.drawing = shot to points
        try {
            while (true) {
                val event = awaitPointerEvent()
                if (state.busy || event.changes.count { it.pressed } > 1) break
                val change = event.changes.firstOrNull { it.id == down.id } ?: break
                // A cancelled touch comes as a lift that's already been taken.
                if (!change.pressed) {
                    if (!change.isConsumed) state.finishDrawing(shot, points, WRect(0f, 0f, size.width / density, size.height / density), tool)
                    break
                }
                change.consume()
                val p = dp(change.position)
                val last = points.last()
                if (tool != ReviewTool.PIN && hypot(p.x - last.x, p.y - last.y) >= 3) {
                    points = points + p
                    state.drawing = shot to points
                }
            }
        } finally {
            state.drawing = null
        }
    }
}

/** The agent's marks and the phone's own over a picture, at one size on the screen whatever the picture's. */
@Composable
private fun BoxScope.Marks(at: ShotKey, shot: PhoneDesignReview.Shot, option: PhoneDesignReview.Option, draft: DesignReviewDraft, state: ReviewPaneState) {
    val measurer = rememberTextMeasurer()
    val mine = draft.marks.orEmpty().filter { it.optionId == option.id && it.shot == at.shot }
    Canvas(Modifier.matchParentSize()) {
        val picture = WRect(0f, 0f, size.width / density, size.height / density)
        scale(density, density, Offset.Zero) {
            shot.marks.orEmpty().forEachIndexed { i, mark ->
                if (state.marksOn || state.shownMark == at.shot to i) agentMark(picture, mark, ReviewDoodle.seed(at.option, at.shot, i))
            }
            for (mark in mine) userMark(picture, mark)
            state.drawing?.takeIf { it.first == at.shot && state.option == at.option }?.let { (_, points) -> drawingSoFar(points, state.tool) }
        }
        for (mark in mine) badge(mark, picture, measurer)
    }
}

private fun strokesPath(strokes: List<DoodleStroke>): Path = Path().apply {
    for (s in strokes) {
        moveTo(s.start.x, s.start.y)
        for (c in s.curves) cubicTo(c[0].x, c[0].y, c[1].x, c[1].y, c[2].x, c[2].y)
    }
}

private fun pen(width: Float) = Stroke(width, cap = StrokeCap.Round, join = StrokeJoin.Round)

private fun DrawScope.agentMark(picture: WRect, mark: PhoneDesignReview.AgentMark, seed: UInt) {
    val strokes = strokesPath(ReviewDoodle.strokes(picture, mark, seed))
    val ink = ReviewInk.of(mark.ink)
    if (mark.kind == "highlight") {
        drawPath(strokes, ink.copy(alpha = 0.3f), style = Stroke(abs(picture.part(mark.box).h) * 1.05f, cap = StrokeCap.Butt, join = StrokeJoin.Round))
    } else {
        drawPath(strokes, ink, style = pen(2.5f))
    }
}

/** One of the phone's own, as it was drawn. */
private fun DrawScope.userMark(picture: WRect, mark: ReviewUserMark) {
    if (mark.kind == "pin") return
    val part = picture.part(mark.box).standardized
    val points = mark.path.orEmpty().mapNotNull { if (it.size == 2) picture.at(it[0], it[1]) else null }
    val stroke = if (points.size > 1) DoodleStroke.through(points) else null
    when {
        mark.kind == "highlight" -> drawPath(strokesPath(listOf(stroke ?: ReviewDoodle.swipe(part))), ReviewInk.mine.copy(alpha = 0.38f), style = pen(max(part.h * 0.85f, 4f)))
        stroke != null -> drawPath(strokesPath(listOf(stroke)), ReviewInk.mine, style = pen(ReviewPaneState.PEN))
        else -> drawOval(ReviewInk.mine, Offset(part.x, part.y), Size(part.w, part.h), style = Stroke(ReviewPaneState.PEN))
    }
}

private fun DrawScope.drawingSoFar(points: List<WPoint>, tool: ReviewTool?) {
    if (points.size < 2) return
    val marker = tool == ReviewTool.HIGHLIGHT
    drawPath(
        strokesPath(listOf(DoodleStroke.through(points))), ReviewInk.mine.copy(alpha = if (marker) 0.38f else 1f),
        style = pen(if (marker) ReviewPaneState.MARKER else ReviewPaneState.PEN),
    )
}

/** A mark's number at its corner: a round badge, or a pin's with its corner on the spot. */
private fun DrawScope.badge(mark: ReviewUserMark, picture: WRect, measurer: TextMeasurer) {
    val pin = mark.kind == "pin"
    val part = picture.part(mark.box).standardized
    val d = 24.dp.toPx()
    val spot = Offset(part.x * density, part.y * density)
    val corner = if (pin) Offset(spot.x, spot.y - d) else Offset(spot.x - d / 2, spot.y - d / 2)
    val shape = Path().apply {
        if (pin) {
            val round = CornerRadius(d / 2)
            // Square at the bottom left, the corner on the spot.
            addRoundRect(RoundRect(corner.x, corner.y, corner.x + d, corner.y + d, round, round, round, CornerRadius(2.dp.toPx())))
        } else {
            addOval(Rect(corner, Size(d, d)))
        }
    }
    translate(0f, 1.dp.toPx()) { drawPath(shape, Color.Black.copy(alpha = 0.35f)) }
    drawPath(shape, ReviewInk.mine)
    // The badge is a fixed size, so its number is too.
    val number = measurer.measure("${mark.n}", TextStyle(color = ReviewInk.mineText, fontSize = 13.sp, fontWeight = FontWeight.Bold), density = Density(density, 1f))
    drawText(number, topLeft = Offset(corner.x + (d - number.size.width) / 2, corner.y + (d - number.size.height) / 2))
}
