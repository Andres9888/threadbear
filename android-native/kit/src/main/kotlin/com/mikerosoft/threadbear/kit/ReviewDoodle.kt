package com.mikerosoft.threadbear.kit

import kotlin.math.PI
import kotlin.math.abs
import kotlin.math.cos
import kotlin.math.hypot
import kotlin.math.max
import kotlin.math.min
import kotlin.math.sin

// The hand-drawn marks on a review's pictures: the agent's, as strokes round
// a part of the picture, and where one drawn on the phone lands. A port of the
// website's review-model.ts and the iPhone's. A picture's rect is its size
// on the screen in dp, so a line's as thick whatever the picture. The app
// draws them; this is the geometry, so the tests can hold it.

data class WPoint(val x: Float, val y: Float)

data class WRect(val x: Float, val y: Float, val w: Float, val h: Float) {
    val midX get() = x + w / 2
    val midY get() = y + h / 2
    val center get() = WPoint(midX, midY)

    /** A point given as fractions of this rect. */
    fun at(fx: Double, fy: Double) = WPoint(x + fx.toFloat() * w, y + fy.toFloat() * h)

    /** A mark's box on this rect, unnormalised as the Mac's is (an arrow's box runs tail to head). */
    fun part(box: List<Double>): WRect {
        if (box.size != 4) return WRect(0f, 0f, 0f, 0f)
        val a = at(box[0], box[1])
        val b = at(box[2], box[3])
        return WRect(a.x, a.y, b.x - a.x, b.y - a.y)
    }

    /** With a positive width and height. */
    val standardized get() = WRect(min(x, x + w), min(y, y + h), abs(w), abs(h))
}

/** A pen stroke: a start and cubic segments (control 1, control 2, end). */
data class DoodleStroke(val start: WPoint, val curves: List<List<WPoint>>) {
    companion object {
        val EMPTY = DoodleStroke(WPoint(0f, 0f), emptyList())

        /** A smooth stroke through points (Catmull-Rom). */
        fun through(points: List<WPoint>): DoodleStroke {
            val start = points.firstOrNull() ?: return EMPTY
            val curves = (0 until points.size - 1).map { i ->
                val p0 = points[max(0, i - 1)]
                val p1 = points[i]
                val p2 = points[i + 1]
                val p3 = if (i + 2 < points.size) points[i + 2] else p2
                listOf(
                    WPoint(p1.x + (p2.x - p0.x) / 6, p1.y + (p2.y - p0.y) / 6),
                    WPoint(p2.x - (p3.x - p1.x) / 6, p2.y - (p3.y - p1.y) / 6),
                    p2,
                )
            }
            return DoodleStroke(start, curves)
        }
    }
}

/** The Mac's seeded wobble (mulberry32), so a mark draws the same every time and the same as on the Mac. */
class DoodleWobble(private var state: UInt) {
    fun next(): Float {
        state += 0x6D2B79F5u
        var t = state
        t = (t xor (t shr 15)) * (t or 1u)
        t = t xor (t + ((t xor (t shr 7)) * (t or 61u)))
        return ((t xor (t shr 14)).toFloat() / UInt.MAX_VALUE.toFloat())
    }
}

object ReviewDoodle {
    /** The Mac's seed for a mark's wobble: option × 97 + shot × 13 + mark + 7. */
    fun seed(option: Int, shot: Int, mark: Int): UInt = (option * 97 + shot * 13 + mark + 7).toUInt()

    /** A loop round a box, a little more than once round, the ends crossing. */
    fun circle(part: WRect, seed: UInt): DoodleStroke {
        val w = DoodleWobble(seed)
        val cx = part.x + part.w / 2
        val cy = part.y + part.h / 2
        val rx = part.w / 2 * 1.42f + 8
        val ry = part.h / 2 * 1.42f + 8
        val start = -2.2f + w.next() * 0.6f
        val turn = 2 * PI.toFloat() * 1.12f
        val n = 22
        val points = (0..n).map { i ->
            val t = start + turn * i / n
            val k = 1 + (w.next() - 0.5f) * 0.06f + (i.toFloat() / n) * 0.05f
            WPoint(cx + cos(t) * rx * k, cy + sin(t) * ry * k)
        }
        return DoodleStroke.through(points)
    }

    /** Two passes under a box's bottom edge, the second a touch lower. */
    fun underline(part: WRect, seed: UInt): List<DoodleStroke> {
        val w = DoodleWobble(seed)
        val bottom = part.y + part.h
        return (0 until 2).map { pass ->
            val points = (0..6).map { i ->
                val f = i / 6f
                WPoint(part.x - 6 + (part.w + 18) * f, bottom + 4 + pass * 5 + (w.next() - 0.5f) * 3 + sin(f * PI.toFloat()) * 2)
            }
            DoodleStroke.through(points)
        }
    }

    /** A marker swipe's middle line, a little uphill; drawn as thick as the box. */
    fun swipe(part: WRect): DoodleStroke {
        val h = part.h
        val x = part.x
        val y = part.y
        return DoodleStroke.through(listOf(WPoint(x - 6, y + h * 0.55f + 2), WPoint(x + part.w / 2, y + h * 0.5f), WPoint(x + part.w + 6, y + h * 0.45f - 2)))
    }

    /** A short bowed arrow landing on `to`, from the side with more room. */
    fun arrow(picture: WRect, to: WPoint): List<DoodleStroke> {
        val dx = if (to.x > picture.midX) -1 else 1
        val dy = if (to.y > picture.midY) -1 else 1
        val from = WPoint(to.x + dx * min(54f, picture.w * 0.2f), to.y + dy * min(40f, picture.h * 0.2f))
        val shaft = DoodleStroke(
            from,
            listOf(listOf(WPoint(from.x, from.y + (to.y - from.y) * 0.55f), WPoint(to.x + (from.x - to.x) * 0.45f, to.y), to)),
        )
        return listOf(shaft, arrowhead(shaft, 12f))
    }

    /** An open arrowhead at a stroke's end. */
    fun arrowhead(stroke: DoodleStroke, size: Float): DoodleStroke {
        val last = stroke.curves.lastOrNull() ?: return DoodleStroke.EMPTY
        val end = last[2]
        val from = if (last[1] != end) last[1] else last[0]
        val len = max(0.001f, hypot(end.x - from.x, end.y - from.y))
        val dx = (end.x - from.x) / len
        val dy = (end.y - from.y) / len
        val bx = end.x - dx * size
        val by = end.y - dy * size
        val wing = size * 0.56f
        val one = WPoint(bx - dy * wing, by + dx * wing)
        val two = WPoint(bx + dy * wing, by - dx * wing)
        return DoodleStroke(one, listOf(listOf(one, end, end), listOf(end, two, two)))
    }

    /** One of the agent's marks. An arrow points at its box's centre. */
    fun strokes(picture: WRect, mark: PhoneDesignReview.AgentMark, seed: UInt): List<DoodleStroke> {
        val part = picture.part(mark.box)
        return when (mark.kind) {
            "circle" -> listOf(circle(part, seed))
            "underline" -> underline(part, seed)
            "highlight" -> listOf(swipe(part))
            "arrow" -> arrow(picture, part.center)
            else -> emptyList()
        }
    }
}

/** A drawing on a picture, as the phone's mark: its box and stroke as fractions of the picture. */
data class DrawnMark(val kind: String, val box: List<Double>, val path: List<List<Double>>) {
    companion object {
        const val MAX_POINTS = 200

        /** A long stroke's points, evenly along the whole of it. */
        private fun thinned(points: List<WPoint>): List<WPoint> =
            if (points.size <= MAX_POINTS) points else (0 until MAX_POINTS).map { points[it * (points.size - 1) / (MAX_POINTS - 1)] }

        /**
         * Null for nothing drawn, or a circle or highlight too short to mean
         * anything. `points` are on `picture`; a drawing that runs off its
         * edge stops at it. `grow` widens a highlight's box by half the marker.
         */
        fun from(kind: String, points: List<WPoint>, picture: WRect, grow: Float): DrawnMark? {
            val first = points.firstOrNull() ?: return null
            if (picture.w <= 0 || picture.h <= 0 || (kind != "pin" && points.size < 3)) return null
            fun frac(q: WPoint) = listOf(((q.x - picture.x) / picture.w).toDouble().coerceIn(0.0, 1.0), ((q.y - picture.y) / picture.h).toDouble().coerceIn(0.0, 1.0))
            val g = if (kind == "highlight") grow else 0f
            val box = if (kind == "pin") frac(first) + frac(first)
            else frac(WPoint(points.minOf { it.x } - g, points.minOf { it.y } - g)) + frac(WPoint(points.maxOf { it.x } + g, points.maxOf { it.y } + g))
            return DrawnMark(kind, box, thinned(points).map(::frac))
        }
    }
}
