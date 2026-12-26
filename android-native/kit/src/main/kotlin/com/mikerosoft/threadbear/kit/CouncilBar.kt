package com.mikerosoft.threadbear.kit

import java.time.Instant
import kotlin.math.PI
import kotlin.math.floor
import kotlin.math.sin
import kotlinx.serialization.json.JsonObject

/**
 * A running council's stage bar (protocol threads.md, "A council"), as the
 * Mac, the iPhone and the website draw it: four dots on a line with the
 * stage it's at lit, the minutes so far, and Finish now and Stop, which send
 * `/council finish` and `/council stop` as typing them would. Mike picked it
 * on 20 Dec 2026 over a live group chat and a note per stage. The thread row
 * carries it while one runs (backend API 157). Each model is a bear standing
 * on the message box ([CouncilSeat]), in the `pose` it sends from API 186.
 */
data class PhoneCouncil(
    val stage: String,
    val startedAt: String,
    val round: Int? = null,
    val finishing: Boolean = false,
    val canFinish: Boolean = false,
    val models: List<Model> = emptyList(),
) {
    data class Model(val name: String, val status: String, val active: Boolean = false, val out: Boolean = false, val pose: String? = null)

    enum class Mark { DONE, NOW, AHEAD }

    enum class Press(val command: String) { FINISH("/council finish"), STOP("/council stop") }

    /** Each stage's mark, in [STAGES] order: a stage this build doesn't know lights none. */
    val marks: List<Mark>
        get() {
            val at = STAGES.indexOfFirst { it.first == stage }
            return STAGES.indices.map { i -> if (at < 0 || i > at) Mark.AHEAD else if (i == at) Mark.NOW else Mark.DONE }
        }

    fun label(i: Int): String {
        val (key, label) = STAGES[i]
        val r = round
        return if (key == "attacks" && r != null && r >= 3) "$label (round $r)" else label
    }

    /** "16 min so far". */
    fun soFar(now: Instant): String {
        val start = FlexibleDate.parseIso(startedAt) ?: return ""
        val mins = maxOf(1L, maxOf(0L, now.toEpochMilli() - start.toEpochMilli()) / 60_000)
        return if (mins < 60) "$mins min so far" else "${mins / 60} h ${mins % 60} min so far"
    }

    /** What the bar says of a press the runner hasn't shown yet, or of Finish now once it has. */
    fun pendingWords(pressed: Press?): String? = when (pressed) {
        Press.STOP -> "Stopping…"
        Press.FINISH -> "Finishing early…"
        null -> if (finishing) "Finishing early" else null
    }

    companion object {
        val STAGES = listOf("alone" to "Alone", "measuring" to "Measuring", "attacks" to "Attacks", "chair" to "Chair")
        const val FINISH_TIP = "Stop what's still working and have the chair decide on what there is so far."
        const val STOP_TIP = "End the council now, with no answer."

        /** A press stands until the row shows it took: Finish now once it's finishing, Stop once it's gone. */
        fun taken(pressed: Press, council: PhoneCouncil?): Boolean = council == null || (pressed == Press.FINISH && council.finishing)

        /** Read leniently: a model it can't read is left out, never the thread. */
        fun read(o: JsonObject): PhoneCouncil? {
            val stage = o.str("stage") ?: return null
            return PhoneCouncil(
                stage = stage,
                startedAt = o.str("startedAt") ?: "",
                round = o.num("round")?.toInt(),
                finishing = o.bool("finishing") == true,
                canFinish = o.bool("canFinish") == true,
                models = o.arr("models")?.lossy { val m = it as JsonObject; Model(m.str("name") ?: "", m.str("status") ?: "", m.bool("active") == true, m.bool("out") == true, m.str("pose")) } ?: emptyList(),
            )
        }
    }
}

/** A council bear's picture: `council_<bear>_<key>.webp` (docs/council-design/bears). */
enum class CouncilPicture(val key: String) {
    WRITING("writing"), SITTING("sitting"), TALKING("talking"), HOLDING("holding"), MEASURING("measuring"), JUDGING("judging"), ASLEEP("asleep"),
}

/** What a model's bear is doing. Arguing sits, and talks when it's its turn. */
enum class CouncilPose(val picture: CouncilPicture) {
    WRITING(CouncilPicture.WRITING),
    SITTING(CouncilPicture.SITTING),
    ARGUING(CouncilPicture.SITTING),
    HOLDING(CouncilPicture.HOLDING),
    MEASURING(CouncilPicture.MEASURING),
    JUDGING(CouncilPicture.JUDGING),
    ASLEEP(CouncilPicture.ASLEEP),
    ;

    companion object {
        /** The model's own pose; without one, or with one this build doesn't know, from whether it's out or working. */
        fun of(m: PhoneCouncil.Model): CouncilPose =
            entries.firstOrNull { it.name.lowercase() == m.pose } ?: if (m.out) ASLEEP else if (m.active) WRITING else SITTING
    }
}

/**
 * One bear on the message box's top edge. [id] stays with the model while
 * its place moves (the chair sitting down in the middle); a lab can be there
 * twice, as a seat and as the chair, so it isn't only the name.
 */
data class CouncilSeat(val id: String, val name: String, val status: String, val bear: String, val pose: CouncilPose) {
    /** What it's doing, without the name its status starts with: "running Evidence 1". */
    val caption: String
        get() {
            if (name.isEmpty() || !status.startsWith(name, ignoreCase = true)) return status
            val rest = status.substring(name.length)
            return if (rest.firstOrNull()?.isLetterOrDigit() == true) status else rest.trim()
        }

    companion object {
        /** Whose bear a model gets, by its name; one this build has no bear for is Threadbear's own, `plain`. */
        fun bear(name: String): String {
            val n = name.lowercase()
            return when {
                "claude" in n -> "claude"
                "codex" in n || "gpt" in n -> "codex"
                else -> listOf("grok", "gemini", "opencode").firstOrNull { it in n } ?: "plain"
            }
        }

        fun asset(bear: String, picture: CouncilPicture) = "council/council_${bear}_${picture.key}.webp"

        /** In the order sent, but for the chair, who sits between the second and third. */
        fun seats(models: List<PhoneCouncil.Model>): List<CouncilSeat> {
            val met = mutableMapOf<String, Int>()
            val sent = models.map { m ->
                val nth = met.merge(m.name, 1, Int::plus)
                CouncilSeat("${m.name}#$nth", m.name, m.status, bear(m.name), CouncilPose.of(m))
            }
            val (chairs, rest) = sent.partition { it.pose == CouncilPose.JUDGING }
            return rest.take(2) + chairs + rest.drop(2)
        }
    }
}

/**
 * Where the bears stand along the message box's top edge, in points from its
 * left. [textScale] is the phone's text size, 1 as it comes.
 */
class CouncilTable(val width: Double, val count: Int, textScale: Double = 1.0) {
    /** Whether each has room for its words beside it (180 points, more with larger text), else they go over its head. */
    val beside = width / maxOf(1, count) >= BEAR + WORDS * maxOf(1.0, textScale)

    val column = (width - INSET * 2) / maxOf(1, count)

    /** Never past its own column, so six on a narrow phone don't overlap. */
    val bearWidth = minOf(if (beside) (if (count >= 4) 104.0 else BEAR) else if (width >= ONE_ROW) 96.0 else 76.0, column)
    val bearHeight = bearWidth * 236 / 240

    /** The left of bear [i]'s column. */
    fun columnLeft(i: Int) = INSET + column * i

    /** The left of bear [i]'s picture: at its column's left with its words beside it, else in its middle. */
    fun bearLeft(i: Int) = columnLeft(i) + if (beside) 0.0 else (column - bearWidth) / 2

    companion object {
        /** The box's width from which its strip is one row, and bears under their words are bigger. */
        const val ONE_ROW = 560.0
        private const val INSET = 4.0
        private const val BEAR = 112.0
        private const val WORDS = 68.0
    }
}

/**
 * How the bears move (docs/council-design/bears/README.md, "Motion"): each
 * answer is only a matter of the time `t`, in seconds on a clock that keeps
 * running, so the app asks as it draws. In points, down and right positive.
 */
object CouncilMotion {
    data class Shift(val x: Double = 0.0, val y: Double = 0.0)

    /** Whose turn it is to talk: seats by their place, [target] null with nobody to throw at. */
    data class Turn(val speaker: Int, val target: Int?, val into: Double) {
        val talking get() = into < TALK
        val mouthOpen get() = talking && floor(into / MOUTH).toInt() % 2 == 0

        /** How far the plane has flown, 0 to 1, or null while it isn't in the air. */
        val flown get() = if (target == null || into < THROWN || into > LANDS) null else (into - THROWN) / (LANDS - THROWN)
    }

    /** The paper plane's middle, its tilt in degrees, and whether it's drawn mirrored, flying left. */
    data class Plane(val x: Double, val y: Double, val tilt: Double, val mirrored: Boolean)

    /** One z over a sleeping bear, from its ear. */
    data class Z(val x: Double, val y: Double, val size: Double, val alpha: Double)

    private const val BEAT = 1.5
    private const val TALK = 1.05
    private const val MOUTH = 0.15
    private const val THROWN = 0.42
    private const val LANDS = 1.04
    private const val NAP = 2.8

    /** Up and back down once: [height] at the middle of [seconds], nothing outside it. */
    private fun hop(since: Double, height: Double, seconds: Double) =
        if (since <= 0 || since >= seconds) 0.0 else -height * sin(PI * since / seconds)

    fun turn(seats: List<CouncilSeat>, t: Double): Turn? {
        val arguing = seats.indices.filter { seats[it].pose == CouncilPose.ARGUING }
        if (arguing.isEmpty() || t < 0) return null
        val beat = floor(t / BEAT).toLong()
        val speaker = arguing[(beat % arguing.size).toInt()]
        val others = seats.indices.filter { it != speaker && seats[it].pose != CouncilPose.ASLEEP }
        val target = if (others.isEmpty()) null else others[(beat % others.size).toInt()]
        return Turn(speaker, target, t - beat * BEAT)
    }

    /** Where bear [i] is from its place at [t]. [turn] is [turn] at the same time, [posedAt] when it took its pose, if we saw it. */
    fun shift(seats: List<CouncilSeat>, i: Int, t: Double, turn: Turn?, posedAt: Double?): Shift {
        val pose = seats.getOrNull(i)?.pose ?: return Shift()
        var x = 0.0
        var y = when (pose) {
            CouncilPose.ASLEEP -> 0.0
            CouncilPose.WRITING -> 0.9 * sin(9 * t + i)
            else -> 1.1 * sin(1.9 * t + 1.7 * i)
        }
        if (pose == CouncilPose.WRITING) x = 0.7 * sin(13 * t + 2 * i)
        if (pose == CouncilPose.JUDGING) y += hop(t % 1.7, 5.0, 0.2)
        if (turn?.target == i) y += hop(turn.into - LANDS, 7.0, 0.26)
        if (posedAt != null) y += hop(t - posedAt, 9.0, 0.34)
        return Shift(x, y)
    }

    /** The picture bear [i] shows: its pose's, but for the one talking. */
    fun picture(seats: List<CouncilSeat>, i: Int, turn: Turn?): CouncilPicture? =
        if (turn?.speaker == i && turn.mouthOpen) CouncilPicture.TALKING else seats.getOrNull(i)?.pose?.picture

    /** The plane in the air, from beside the speaker's head to beside the other's, `y` from the bears' tops. */
    fun plane(table: CouncilTable, turn: Turn?): Plane? {
        val p = turn?.flown ?: return null
        val left = turn.target!! < turn.speaker
        val side = table.bearWidth * if (left) -0.3 else 0.3
        val from = table.bearLeft(turn.speaker) + table.bearWidth / 2 + side
        val to = table.bearLeft(turn.target) + table.bearWidth / 2 - side
        return Plane(from + (to - from) * p, table.bearHeight * 0.3 - 37 * sin(PI * p), -18 + 50 * p, left)
    }

    /** The two z's over a sleeping bear, half a nap apart. */
    fun zs(t: Double): List<Z> = listOf(0.0, 0.5).map { late ->
        val p = (t / NAP + late).mod(1.0)
        Z(x = 7 * p + 1.5 * sin(2 * PI * p), y = -18 * p, size = 5 + 4 * p, alpha = sin(PI * p))
    }
}
