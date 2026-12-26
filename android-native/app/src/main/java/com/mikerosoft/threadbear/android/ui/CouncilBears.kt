package com.mikerosoft.threadbear.android.ui

import android.content.Context
import android.graphics.BitmapFactory
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.WindowInsets
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.ime
import androidx.compose.foundation.layout.offset
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.DoubleState
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.State
import androidx.compose.runtime.derivedStateOf
import androidx.compose.runtime.getValue
import androidx.compose.runtime.key
import androidx.compose.runtime.mutableDoubleStateOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.snapshots.Snapshot
import androidx.compose.runtime.withFrameNanos
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.drawBehind
import androidx.compose.ui.geometry.CornerRadius
import androidx.compose.ui.geometry.Offset
import androidx.compose.ui.geometry.Size
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.graphics.ImageBitmap
import androidx.compose.ui.graphics.Path
import androidx.compose.ui.graphics.StrokeCap
import androidx.compose.ui.graphics.StrokeJoin
import androidx.compose.ui.graphics.asImageBitmap
import androidx.compose.ui.graphics.drawscope.DrawScope
import androidx.compose.ui.graphics.drawscope.Stroke
import androidx.compose.ui.graphics.drawscope.withTransform
import androidx.compose.ui.graphics.graphicsLayer
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.platform.LocalLayoutDirection
import androidx.compose.ui.platform.LocalWindowInfo
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextAlign
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.IntSize
import androidx.compose.ui.unit.LayoutDirection
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import androidx.lifecycle.Lifecycle
import androidx.lifecycle.compose.LocalLifecycleOwner
import androidx.lifecycle.repeatOnLifecycle
import com.mikerosoft.threadbear.kit.CouncilMotion
import com.mikerosoft.threadbear.kit.CouncilPicture
import com.mikerosoft.threadbear.kit.CouncilPose
import com.mikerosoft.threadbear.kit.CouncilSeat
import com.mikerosoft.threadbear.kit.CouncilTable
import com.mikerosoft.threadbear.kit.PhoneCouncil
import kotlin.math.roundToInt
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.withContext

/**
 * A running council's models as bears standing on the message box's top
 * edge, as if it were their table (docs/council-design/bears/README.md):
 * who each is and what it's doing over its head, or beside it where there's
 * room. How they move is the kit's CouncilMotion, asked only as they're
 * drawn, so a moving bear composes nothing again.
 */
@Composable
fun CouncilBears(council: PhoneCouncil) {
    val seats = remember(council.models) { CouncilSeat.seats(council.models) }
    if (seats.isEmpty() || !roomForBears()) return
    val moving = !animationsOff()
    val clock = rememberCouncilClock(moving)
    val context = LocalContext.current.applicationContext
    val bears = seats.map { it.bear }.distinct()
    LaunchedEffect(bears) { BearPictures.load(context, bears) }
    // Left to right whatever the phone's language, as what flies between them is.
    CompositionLocalProvider(LocalLayoutDirection provides LayoutDirection.Ltr) {
        BoxWithConstraints(Modifier.fillMaxWidth()) {
            val textScale = LocalDensity.current.fontScale.toDouble()
            val table = remember(maxWidth, seats.size, textScale) { CouncilTable(maxWidth.value.toDouble(), seats.size, textScale) }
            Row(Modifier.padding(start = table.columnLeft(0).dp, top = if (table.beside) 14.dp else 4.dp), verticalAlignment = Alignment.Bottom) {
                seats.forEachIndexed { i, seat ->
                    key(seat.id) { SeatView(seats, i, table, clock, moving) }
                }
            }
            if (moving && seats.any { it.pose == CouncilPose.ARGUING || it.pose == CouncilPose.ASLEEP }) {
                InTheAir(seats, table, clock, Modifier.matchParentSize())
            }
        }
    }
}

/**
 * Whether the window has room for them: on a phone on its side, or a small
 * one with the keyboard up, they'd leave none for the thread or the words
 * being typed. Then only the strip shows.
 */
@Composable
private fun roomForBears(): Boolean {
    val window = LocalWindowInfo.current
    val ime = WindowInsets.ime
    val density = LocalDensity.current
    val room by remember(window, ime, density) {
        derivedStateOf { with(density) { (window.containerSize.height - ime.getBottom(density)).toDp() } >= 440.dp }
    }
    return room
}

/**
 * Seconds that go up while the screen's in front, about 30 times a second.
 * Read it only while drawing (a draw or graphicsLayer block): read in
 * composition, it would compose everything there again each time.
 */
@Composable
private fun rememberCouncilClock(running: Boolean): DoubleState {
    val clock = remember { mutableDoubleStateOf(0.0) }
    val lifecycle = LocalLifecycleOwner.current.lifecycle
    LaunchedEffect(running, lifecycle) {
        if (!running) return@LaunchedEffect
        lifecycle.repeatOnLifecycle(Lifecycle.State.RESUMED) {
            var last = withFrameNanos { it }
            while (true) {
                // Most of a 30th of a second asleep, then the next frame, so a
                // 120 Hz screen isn't woken for frames nothing moves on.
                delay(25)
                withFrameNanos { now ->
                    clock.doubleValue += (now - last) / 1e9
                    last = now
                }
            }
        }
    }
    return clock
}

/** One bear and its words. A screen reader hears its whole status, and nothing of the picture. */
@Composable
private fun SeatView(seats: List<CouncilSeat>, i: Int, table: CouncilTable, clock: DoubleState, moving: Boolean) {
    val seat = seats[i]
    val said = Modifier.clearAndSetSemantics { contentDescription = seat.status }
    if (table.beside) {
        Row(Modifier.width(table.column.dp).then(said), verticalAlignment = Alignment.Bottom) {
            Bear(seats, i, table, clock, moving)
            Column(Modifier.weight(1f).padding(horizontal = 4.dp).padding(bottom = 8.dp)) { Words(seat, TextAlign.Start, lines = 3) }
        }
    } else {
        Column(Modifier.width(table.column.dp).then(said), horizontalAlignment = Alignment.CenterHorizontally) {
            Column(Modifier.padding(horizontal = 3.dp), horizontalAlignment = Alignment.CenterHorizontally) { Words(seat, TextAlign.Center, lines = 2) }
            Spacer(Modifier.height(3.dp))
            Bear(seats, i, table, clock, moving)
        }
    }
}

@Composable
private fun Words(seat: CouncilSeat, align: TextAlign, lines: Int) {
    val colors = MaterialTheme.colorScheme
    val name = if (lines > 2) 14.sp else 12.sp
    val status = if (lines > 2) 12.sp else 11.sp
    Text(seat.name, fontSize = name, lineHeight = name * 1.25, fontWeight = FontWeight.SemiBold, color = colors.onSurface, maxLines = 1, overflow = TextOverflow.Ellipsis, textAlign = align)
    if (seat.caption.isNotEmpty()) {
        Text(seat.caption, fontSize = status, lineHeight = status * 1.2, color = colors.onSurfaceVariant, maxLines = lines, overflow = TextOverflow.Ellipsis, textAlign = align)
    }
}

@Composable
private fun Bear(seats: List<CouncilSeat>, i: Int, table: CouncilTable, clock: DoubleState, moving: Boolean) {
    val seat = seats[i]
    // When it took the pose it's in, for the hop; none for the pose it arrived in.
    val posed = remember { object { var pose = seat.pose; var at: Double? = null } }
    if (posed.pose != seat.pose) {
        posed.pose = seat.pose
        posed.at = Snapshot.withoutReadObservation { clock.doubleValue }
    }
    // Only changes as the mouth does, so the picture isn't drawn again for every step.
    val picture: State<CouncilPicture> = remember(seats, i, moving) {
        derivedStateOf { CouncilMotion.picture(seats, i, if (moving) CouncilMotion.turn(seats, clock.doubleValue) else null) ?: seat.pose.picture }
    }
    Spacer(
        Modifier
            // Its feet just behind the box, so no gap opens under them as it breathes.
            .offset(y = 1.dp)
            .size(table.bearWidth.dp, table.bearHeight.dp)
            .graphicsLayer {
                if (!moving) return@graphicsLayer
                val t = clock.doubleValue
                val shift = CouncilMotion.shift(seats, i, t, CouncilMotion.turn(seats, t), posed.at)
                translationX = shift.x.dp.toPx()
                translationY = shift.y.dp.toPx()
            }
            .drawBehind {
                val image = BearPictures[seat.bear, picture.value] ?: return@drawBehind
                drawImage(image, dstSize = IntSize(size.width.roundToInt(), size.height.roundToInt()))
            },
    )
}

/** What's over the bears: the paper plane, the talking one's speech bubble (only with its words beside it, as over its head they're in the way) and the sleeping one's z's. */
@Composable
private fun InTheAir(seats: List<CouncilSeat>, table: CouncilTable, clock: DoubleState, modifier: Modifier) {
    val ink = MaterialTheme.colorScheme.onSurfaceVariant
    Spacer(
        modifier.drawBehind {
            fun px(points: Double) = points.toFloat() * density
            val t = clock.doubleValue
            val top = size.height - px(table.bearHeight)
            val turn = CouncilMotion.turn(seats, t)
            CouncilMotion.plane(table, turn)?.let { p ->
                withTransform({
                    translate(px(p.x), top + px(p.y))
                    scale(if (p.mirrored) -1f else 1f, 1f, Offset.Zero)
                    rotate(p.tilt.toFloat(), Offset.Zero)
                }) { paperPlane() }
            }
            if (table.beside && turn?.talking == true) {
                withTransform({ translate(px(table.bearLeft(turn.speaker) + table.bearWidth * 0.86), top - px(10.0)) }) { bubble() }
            }
            seats.forEachIndexed { i, seat ->
                if (seat.pose != CouncilPose.ASLEEP) return@forEachIndexed
                val x = px(table.bearLeft(i) + table.bearWidth * 0.84)
                val y = top + px(table.bearHeight * 0.16)
                for (z in CouncilMotion.zs(t)) {
                    withTransform({ translate(x + px(z.x), y + px(z.y)) }) { z(px(z.size), ink.copy(alpha = z.alpha.toFloat())) }
                }
            }
        },
    )
}

private val CREAM = Color(0xFFF6EFDC)
private val PENCIL = Color(0xFF8D8268)

/** A folded paper plane, nose to the right, round the middle of where it's drawn. */
private fun DrawScope.paperPlane() {
    val u = 1.dp.toPx()
    val wing = Path().apply { moveTo(10 * u, 0f); lineTo(-9 * u, -7 * u); lineTo(-5 * u, 0f); close() }
    val under = Path().apply { moveTo(10 * u, 0f); lineTo(-5 * u, 0f); lineTo(-7 * u, 6 * u); close() }
    drawPath(wing, CREAM)
    drawPath(under, Color(0xFFDCD2B8))
    val edge = Stroke(1 * u, join = StrokeJoin.Round)
    drawPath(wing, PENCIL, style = edge)
    drawPath(under, PENCIL, style = edge)
}

/** A cream speech bubble with three short lines in it, its tail toward the bear at its bottom left. */
private fun DrawScope.bubble() {
    val u = 1.dp.toPx()
    drawRoundRect(CREAM, size = Size(28 * u, 20 * u), cornerRadius = CornerRadius(6 * u))
    drawPath(Path().apply { moveTo(4 * u, 16 * u); lineTo(0f, 25 * u); lineTo(11 * u, 19 * u); close() }, CREAM)
    listOf(18, 14, 9).forEachIndexed { i, w ->
        val y = (5.5f + 4.5f * i) * u
        drawLine(PENCIL, Offset(5 * u, y), Offset((5 + w) * u, y), 1.6f * u, StrokeCap.Round)
    }
}

private fun DrawScope.z(size: Float, color: Color) {
    val path = Path().apply { moveTo(0f, 0f); lineTo(size, 0f); lineTo(0f, size); lineTo(size, size) }
    drawPath(path, color, style = Stroke(1.6.dp.toPx(), cap = StrokeCap.Round, join = StrokeJoin.Round))
}

/**
 * The bears' pictures from the app's assets, each decoded once, off the main
 * thread, and kept: all of a bear's together, so a new pose is there the
 * moment it's asked for. Drawing reads them, so one that's just come in is
 * drawn without composing again.
 */
private object BearPictures {
    private val pictures = mutableStateMapOf<String, ImageBitmap>()
    private val one = Mutex()

    operator fun get(bear: String, picture: CouncilPicture): ImageBitmap? = pictures[CouncilSeat.asset(bear, picture)]

    suspend fun load(context: Context, bears: List<String>) = one.withLock {
        withContext(Dispatchers.IO) {
            for (path in bears.flatMap { bear -> CouncilPicture.entries.map { CouncilSeat.asset(bear, it) } }) {
                if (path in pictures) continue
                val image = runCatching { context.assets.open(path).use(BitmapFactory::decodeStream) }.getOrNull() ?: continue
                image.prepareToDraw()
                pictures[path] = image.asImageBitmap()
            }
        }
    }
}
