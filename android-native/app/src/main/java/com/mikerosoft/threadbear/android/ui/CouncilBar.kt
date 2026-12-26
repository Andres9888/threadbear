package com.mikerosoft.threadbear.android.ui

import androidx.compose.foundation.BorderStroke
import androidx.compose.foundation.background
import androidx.compose.foundation.border
import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.BoxWithConstraints
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.PaddingValues
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.heightIn
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.layout.widthIn
import androidx.compose.foundation.shape.CircleShape
import androidx.compose.material3.HorizontalDivider
import androidx.compose.material3.LocalMinimumInteractiveComponentSize
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.OutlinedButton
import androidx.compose.material3.Text
import androidx.compose.runtime.Composable
import androidx.compose.runtime.CompositionLocalProvider
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.platform.LocalDensity
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.semantics.semantics
import androidx.compose.ui.text.TextStyle
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.rememberTextMeasurer
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.mikerosoft.threadbear.kit.CouncilTable
import com.mikerosoft.threadbear.kit.PhoneCouncil

/**
 * A running council's strip along the top of the message box (the kit's
 * PhoneCouncil, as the iPhone's CouncilBarView): the stage it's at, the
 * minutes so far, and Finish now and Stop, which send `/council finish` and
 * `/council stop` as typing them would, with a hairline under it. Its models
 * are the bears over the box ([CouncilBears]). A press shows at once and
 * takes no more taps until the row shows it took.
 */
@Composable
fun CouncilBar(council: PhoneCouncil, send: (PhoneCouncil.Press, failed: () -> Unit) -> Unit) {
    var pressed by remember { mutableStateOf<Pair<PhoneCouncil.Press, String>?>(null) }
    val standing = pressed?.takeIf { it.second == council.startedAt && !PhoneCouncil.taken(it.first, council) }?.first
    fun press(p: PhoneCouncil.Press) {
        pressed = p to council.startedAt
        send(p) { pressed = null }
    }
    BoxWithConstraints(Modifier.fillMaxWidth().semantics { contentDescription = "Council progress" }) {
        val oneRow = maxWidth.value >= CouncilTable.ONE_ROW
        Column {
            if (oneRow) {
                Row(Modifier.padding(horizontal = 16.dp, vertical = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    StageLine(council, Modifier.weight(1f))
                    Spacer(Modifier.width(20.dp))
                    SoFar(council, standing)
                    Spacer(Modifier.width(12.dp))
                    PressButtons(council, standing, ::press)
                }
            } else {
                Column(Modifier.padding(start = 14.dp, end = 14.dp, top = 11.dp, bottom = 8.dp), verticalArrangement = Arrangement.spacedBy(8.dp)) {
                    StageLine(council, Modifier.fillMaxWidth())
                    Row(verticalAlignment = Alignment.CenterVertically) {
                        SoFar(council, standing, Modifier.weight(1f))
                        PressButtons(council, standing, ::press)
                    }
                }
            }
            HorizontalDivider(color = MaterialTheme.colorScheme.outline)
        }
    }
}

/** The four stages on a line. Where their names don't all fit (large text, a narrow phone), only the one it's at keeps its name. */
@Composable
private fun StageLine(council: PhoneCouncil, modifier: Modifier) {
    val signals = LocalSignals.current
    val colors = MaterialTheme.colorScheme
    val marks = council.marks
    val measurer = rememberTextMeasurer()
    val density = LocalDensity.current
    val base = MaterialTheme.typography.bodySmall
    fun style(mark: PhoneCouncil.Mark): TextStyle =
        base.copy(fontSize = 12.sp, fontWeight = if (mark == PhoneCouncil.Mark.NOW) FontWeight.SemiBold else FontWeight.Normal)
    val wants = remember(marks, council.round, density, base) {
        with(density) {
            marks.indices.fold(((DOT + DOT_GAP) * marks.size + (LINE + LINE_GAP * 2) * (marks.size - 1)).toPx()) { sum, i ->
                sum + measurer.measure(council.label(i), style(marks[i]), maxLines = 1).size.width
            }
        }
    }
    BoxWithConstraints(modifier) {
        val named = wants <= constraints.maxWidth
        Row(verticalAlignment = Alignment.CenterVertically) {
            marks.forEachIndexed { i, mark ->
                if (i > 0) {
                    Box(
                        Modifier.weight(1f).widthIn(min = LINE).padding(horizontal = LINE_GAP).height(2.dp)
                            .background(if (mark == PhoneCouncil.Mark.AHEAD) colors.outline else signals.done),
                    )
                }
                val lit = when (mark) {
                    PhoneCouncil.Mark.DONE -> signals.done
                    PhoneCouncil.Mark.NOW -> signals.needsYou
                    PhoneCouncil.Mark.AHEAD -> Color.Transparent
                }
                val says = named || mark == PhoneCouncil.Mark.NOW
                Box(
                    Modifier.size(DOT).background(lit, CircleShape)
                        .border(2.dp, if (mark == PhoneCouncil.Mark.AHEAD) signals.faint else lit, CircleShape)
                        .then(if (says) Modifier else Modifier.semantics { contentDescription = council.label(i) }),
                )
                if (says) {
                    Spacer(Modifier.width(DOT_GAP))
                    Text(
                        council.label(i), style = style(mark), maxLines = 1, overflow = TextOverflow.Ellipsis,
                        color = when (mark) {
                            PhoneCouncil.Mark.NOW -> colors.onSurface
                            PhoneCouncil.Mark.DONE -> colors.onSurfaceVariant
                            PhoneCouncil.Mark.AHEAD -> signals.faint
                        },
                    )
                }
            }
        }
    }
}

private val DOT = 10.dp
private val DOT_GAP = 4.dp
private val LINE = 6.dp
private val LINE_GAP = 5.dp

/** "16 min so far", or what a press is doing. */
@Composable
private fun SoFar(council: PhoneCouncil, standing: PhoneCouncil.Press?, modifier: Modifier = Modifier) {
    val now = rememberNow(20_000)
    Text(council.pendingWords(standing) ?: council.soFar(now), style = MaterialTheme.typography.bodySmall, color = MaterialTheme.colorScheme.onSurfaceVariant, modifier = modifier)
}

@Composable
private fun PressButtons(council: PhoneCouncil, standing: PhoneCouncil.Press?, press: (PhoneCouncil.Press) -> Unit) {
    // Drawn small, as a tap reaches past their edges anyway.
    CompositionLocalProvider(LocalMinimumInteractiveComponentSize provides 0.dp) {
        Row(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
            if (council.canFinish || standing == PhoneCouncil.Press.FINISH) {
                PressButton("Finish now", PhoneCouncil.FINISH_TIP, standing == null) { press(PhoneCouncil.Press.FINISH) }
            }
            PressButton("Stop", PhoneCouncil.STOP_TIP, standing == null) { press(PhoneCouncil.Press.STOP) }
        }
    }
}

@Composable
private fun PressButton(words: String, tip: String, enabled: Boolean, onClick: () -> Unit) {
    // The default outline is all but the box's own grey.
    OutlinedButton(
        onClick = onClick, enabled = enabled, border = BorderStroke(1.dp, MaterialTheme.colorScheme.outline.copy(alpha = if (enabled) 1f else 0.5f)),
        contentPadding = PaddingValues(horizontal = 12.dp, vertical = 2.dp),
        modifier = Modifier.heightIn(min = 32.dp).semantics { contentDescription = tip },
    ) { Text(words, fontSize = 13.sp, maxLines = 1) }
}
