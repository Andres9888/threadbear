package com.mikerosoft.threadbear.kit

import java.time.Instant
import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.jsonObject

/** A running council's stage bar, read from the thread row (Mike, 20 Dec 2026). */
class CouncilBarTest {
    private val row = Json.parseToJsonElement(
        """{"stage":"measuring","startedAt":"2026-12-20T10:00:00.000Z","canFinish":true,"models":[{"name":"Grok","status":"Grok running Evidence 1","active":true},{"name":"Codex","status":"Codex dropped out","out":true},7],"later":1}""",
    ).jsonObject

    @Test fun readsLenientlyAndLightsTheStage() {
        val bar = PhoneCouncil.read(row)!!
        assertEquals(listOf(PhoneCouncil.Mark.DONE, PhoneCouncil.Mark.NOW, PhoneCouncil.Mark.AHEAD, PhoneCouncil.Mark.AHEAD), bar.marks)
        assertEquals(listOf("Grok running Evidence 1", "Codex dropped out"), bar.models.map { it.status })
        assertTrue(bar.models[0].active && bar.models[1].out)
        assertTrue(PhoneCouncil("answer", "").marks.all { it == PhoneCouncil.Mark.AHEAD })
        assertEquals("Attacks (round 3)", PhoneCouncil("attacks", "", round = 3).label(2))
    }

    @Test fun minutesSoFarAndPresses() {
        val bar = PhoneCouncil.read(row)!!
        val start = Instant.parse("2026-12-20T10:00:00Z")
        assertEquals("1 min so far", bar.soFar(start.plusSeconds(5)))
        assertEquals("16 min so far", bar.soFar(start.plusSeconds(16 * 60)))
        assertEquals("1 h 15 min so far", bar.soFar(start.plusSeconds(75 * 60)))
        assertEquals("Stopping…", bar.pendingWords(PhoneCouncil.Press.STOP))
        assertNull(bar.pendingWords(null))
        assertFalse(PhoneCouncil.taken(PhoneCouncil.Press.FINISH, bar))
        assertTrue(PhoneCouncil.taken(PhoneCouncil.Press.FINISH, bar.copy(finishing = true)))
        assertTrue(PhoneCouncil.taken(PhoneCouncil.Press.STOP, null))
        assertEquals("/council finish", PhoneCouncil.Press.FINISH.command)
    }

    private fun model(name: String, pose: String? = null, active: Boolean = false, out: Boolean = false) =
        PhoneCouncil.Model(name, "$name busy", active, out, pose)

    private fun seats(vararg poses: String) = CouncilSeat.seats(poses.mapIndexed { i, p -> model("M$i", p) })

    @Test fun aBearByNameAndAPictureByPose() {
        assertEquals(
            listOf("claude", "codex", "codex", "grok", "gemini", "opencode", "plain", "plain"),
            listOf("Claude Opus", "Codex", "GPT-6", "Grok", "Gemini", "OpenCode", "Kimi", "").map(CouncilSeat::bear),
        )
        for (key in listOf("writing", "sitting", "holding", "measuring", "judging", "asleep")) assertEquals(key, CouncilPose.of(model("Grok", key)).picture.key)
        assertEquals(CouncilPose.ARGUING, CouncilPose.of(model("Grok", "arguing", active = true)))
        assertEquals(CouncilPicture.SITTING, CouncilPose.ARGUING.picture)
        // None, or one from a newer runner.
        for (pose in listOf(null, "juggling", "talking")) {
            assertEquals(CouncilPose.ASLEEP, CouncilPose.of(model("Grok", pose, out = true)))
            assertEquals(CouncilPose.WRITING, CouncilPose.of(model("Grok", pose, active = true)))
            assertEquals(CouncilPose.SITTING, CouncilPose.of(model("Grok", pose)))
        }
        assertEquals("council/council_plain_talking.webp", CouncilSeat.asset("plain", CouncilPicture.TALKING))
    }

    @Test fun aPoseItCantReadIsNone() {
        val o = Json.parseToJsonElement("""{"stage":"attacks","models":[{"name":"Grok","status":"","pose":"arguing"},{"name":"Codex","status":"","pose":7},{"name":"Claude","status":"","pose":{}}]}""").jsonObject
        assertEquals(CouncilPose.ARGUING, CouncilPose.of(PhoneCouncil.read(o)!!.models[0]))
        assertEquals(listOf(CouncilPose.SITTING, CouncilPose.SITTING), PhoneCouncil.read(o)!!.models.drop(1).map(CouncilPose::of))
    }

    @Test fun theChairSitsThird() {
        fun order(vararg m: PhoneCouncil.Model) = CouncilSeat.seats(m.toList()).map { it.id }
        assertEquals(listOf("Claude#1", "Codex#1", "Claude#2", "Grok#1"), order(model("Claude"), model("Codex"), model("Grok"), model("Claude", "judging")))
        assertEquals(listOf("Claude#1", "Codex#1", "Grok#1"), order(model("Claude"), model("Codex"), model("Grok", "judging")))
        assertEquals(listOf("Claude#1", "Grok#1"), order(model("Grok", "judging"), model("Claude")))
        assertEquals(emptyList(), order())
    }

    @Test fun theCaptionLeavesOutTheName() {
        fun caption(name: String, status: String) = CouncilSeat.seats(listOf(PhoneCouncil.Model(name, status))).single().caption
        assertEquals("running Evidence 1", caption("Grok", "Grok running Evidence 1"))
        assertEquals("ran short", caption("Grok", "grok ran short"))
        assertEquals("Grokking it", caption("Grok", "Grokking it"))
        assertEquals("working alone", caption("", "working alone"))
        assertEquals("", caption("Grok", "Grok"))
    }

    @Test fun theyTakeTurnsArguing() {
        val s = seats("arguing", "asleep", "arguing", "holding")
        // Beat by beat: the speakers go round, and so do those awake to throw at.
        assertEquals(listOf(0 to 2, 2 to 3, 0 to 2, 2 to 3), (0..3).map { CouncilMotion.turn(s, it * 1.5 + 0.1)!!.let { t -> t.speaker to t.target } })
        val three = seats("arguing", "arguing", "arguing")
        assertEquals(listOf(0 to 1, 1 to 2, 2 to 0, 0 to 2), (0..3).map { CouncilMotion.turn(three, it * 1.5 + 0.1)!!.let { t -> t.speaker to t.target } })
        assertNull(CouncilMotion.turn(seats("writing", "sitting"), 1.0))
        // Nobody awake to throw at: it talks, with no plane.
        val alone = CouncilMotion.turn(seats("arguing", "asleep"), 0.7)!!
        assertNull(alone.target)
        assertNull(CouncilMotion.plane(CouncilTable(360.0, 2), alone))
        assertTrue(alone.talking)
    }

    @Test fun theSpeakersMouthOpensAndShuts() {
        val s = seats("arguing", "sitting")
        fun at(t: Double, i: Int = 0) = CouncilMotion.picture(s, i, CouncilMotion.turn(s, t))
        assertEquals(CouncilPicture.TALKING, at(0.05))
        assertEquals(CouncilPicture.SITTING, at(0.2))
        assertEquals(CouncilPicture.TALKING, at(0.35))
        assertEquals(CouncilPicture.SITTING, at(1.2))
        assertEquals(CouncilPicture.SITTING, at(0.05, i = 1))
        assertFalse(CouncilMotion.turn(s, 1.1)!!.talking)
        // Still: no turn, so the pose's own picture.
        assertEquals(CouncilPicture.SITTING, CouncilMotion.picture(s, 0, null))
    }

    @Test fun thePlaneFliesInAnArcAndTheHitBearHops() {
        val s = seats("arguing", "arguing", "sitting")
        val table = CouncilTable(360.0, 3)
        fun plane(t: Double) = CouncilMotion.plane(table, CouncilMotion.turn(s, t))
        assertNull(plane(0.4))
        assertNull(plane(1.06))
        val start = plane(0.4201)!!
        val middle = plane(0.73)!!
        val end = plane(1.0399)!!
        assertEquals(-18.0, start.tilt, 0.1)
        assertEquals(32.0, end.tilt, 0.1)
        assertEquals(37.0, start.y - middle.y, 0.1)
        assertTrue(start.x < middle.x && middle.x < end.x && !start.mirrored)
        // The third of three throws back at the first, so its plane flies left.
        val back = CouncilMotion.turn(seats("arguing", "arguing", "arguing"), 3.7)!!
        assertTrue(CouncilMotion.plane(table, back)!!.mirrored)
        fun y(t: Double, i: Int) = CouncilMotion.shift(s, i, t, CouncilMotion.turn(s, t), null).y
        assertTrue(y(1.17, 1) < -5)
        assertTrue(kotlin.math.abs(y(1.17, 0)) <= 1.1)
        assertTrue(kotlin.math.abs(y(1.4, 1)) <= 1.1)
    }

    @Test fun breathingHopsAndSleep() {
        val s = seats("writing", "asleep", "judging", "sitting")
        fun shift(i: Int, t: Double, posedAt: Double? = null) = CouncilMotion.shift(s, i, t, null, posedAt)
        for (k in 0..200) {
            val t = k * 0.037
            assertTrue(kotlin.math.abs(shift(0, t).x) <= 0.7 && kotlin.math.abs(shift(0, t).y) <= 0.9)
            assertEquals(CouncilMotion.Shift(), shift(1, t))
            assertEquals(0.0, shift(3, t).x)
            for (z in CouncilMotion.zs(t)) assertTrue(z.alpha in 0.0..1.0 && z.y in -18.0..0.0)
        }
        assertTrue(shift(2, 1.7 * 3 + 0.1).y < -3.8)
        assertEquals(-9.0, shift(1, 10.17, posedAt = 10.0).y, 1e-6)
        assertEquals(0.0, shift(1, 10.4, posedAt = 10.0).y)
    }

    @Test fun whereTheyStand() {
        val phone = CouncilTable(344.0, 3)
        assertFalse(phone.beside)
        assertEquals(76.0, phone.bearWidth)
        assertEquals(phone.columnLeft(1) + phone.column / 2, phone.bearLeft(1) + 38)
        assertEquals(172.0, phone.bearLeft(1) + 38)
        // Words beside the bears from 180 points each, whatever the box's width.
        assertTrue(CouncilTable(540.0, 3).let { it.beside && it.bearWidth == 112.0 && it.bearLeft(2) == it.columnLeft(2) })
        assertFalse(CouncilTable(539.0, 3).beside)
        assertFalse(CouncilTable(800.0, 5).beside)
        assertTrue(CouncilTable(900.0, 5).beside)
        assertFalse(CouncilTable(540.0, 3, textScale = 1.5).beside)
        assertTrue(CouncilTable(540.0, 3, textScale = 0.85).beside)
        assertEquals(104.0, CouncilTable(720.0, 4).bearWidth)
        assertEquals(listOf(76.0, 96.0), listOf(559.0, 560.0).map { CouncilTable(it, 5).bearWidth })
        val six = CouncilTable(320.0, 6)
        assertTrue(six.bearWidth <= six.column)
    }
}
