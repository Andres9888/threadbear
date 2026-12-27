package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFalse
import kotlin.test.assertNotNull
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put

/** DesignReviewsTests.swift's cases, and the marks' geometry. */
class DesignReviewsTest {
    private fun read(json: String) = PhoneDesignReview.read(parseJson(json) as JsonObject)

    private fun review() = read("""{"id":"r","title":"Layout","status":"pending","revision":0,"recommended":"A","draft":{"notes":{}},"options":[{"id":"A","title":"First","shots":[{"src":"review:r:a","kind":"page"}]},{"id":"B","title":"Today","reference":true,"shots":[]}]}""")

    private fun mark(n: Int, option: String = "A", shot: Int = 0, box: List<Double>, storageId: String? = null) =
        ReviewUserMark(n, optionId = option, shot = shot, box = box, storageId = storageId)

    @Test fun selectionAndNoneAreExclusive() {
        val review = review()
        var draft = DesignReviewDraft()
        assertFalse(draft.canSend(review))
        draft = draft.pick("A", true)
        assertTrue(draft.canSend(review))
        draft = draft.pickNone(true)
        assertTrue(draft.picks.isEmpty())
        assertTrue(draft.canSend(review))
        draft = draft.pick("A", true)
        assertNull(draft.none)
        draft = draft.pick("B", true)
        // B is a reference.
        assertFalse(draft.canSend(review))
    }

    @Test fun notesAndReadOnlyReviews() {
        var review = review()
        var draft = DesignReviewDraft(notes = mapOf("B" to "Keep this spacing"))
        assertTrue(draft.canSend(review))
        review = review.copy(status = "answered")
        assertFalse(draft.canSend(review))
        review = review.copy(status = "pending")
        draft = draft.copy(reply = "x".repeat(8001))
        assertFalse(draft.canSend(review))
    }

    @Test fun reviewCommandResultsReadWithoutBreakingSlashCommands() {
        val status = CommandStatus.read(parseJson("""{"state":"done","result":{"reviews":[{"id":"r","title":"Layout"}]}}""") as JsonObject)
        assertEquals("r", status.designReviews?.reviews?.first()?.id)
        assertNull(status.commands)
        val slash = CommandStatus.read(parseJson("""{"state":"done","result":[{"name":"/x","source":"builtin"}]}""") as JsonObject)
        assertNull(slash.designReviews)
    }

    @Test fun aReviewComesAsJSONTextWithAnyNoteKeys() {
        val inner = """{"review":{"id":"r","title":"T","status":"pending","revision":0,"draft":{"notes":{"Café":"tighter","${'$'}odd":"x"}},"options":[]}}"""
        val outer = buildJsonObject { put("state", "done"); put("result", inner) }
        val status = CommandStatus.read(outer)
        assertEquals("tighter", status.designReviews?.review?.draft?.notes?.get("Café"))
        assertEquals("x", status.designReviews?.review?.draft?.notes?.get("\$odd"))
        assertNull(status.commands)
    }

    @Test fun notesGoAsAListSoAnyOptionIdIsSafe() {
        val draft = DesignReviewDraft(notes = mapOf("Café" to "second", "\$weird" to "first"))
        assertEquals(
            JsonArray(listOf(
                buildJsonObject { put("id", "\$weird"); put("text", "first") },
                buildJsonObject { put("id", "Café"); put("text", "second") },
            )),
            draft.arguments["notes"],
        )
    }

    @Test fun aStillWithNoPreviewSaysSo() {
        val review = read("""{"id":"r","title":"T","status":"pending","revision":0,"draft":{"notes":{}},"options":[{"id":"A","title":"A","shots":[{"src":"review:r:a","kind":"image","preview":false},{"src":"review:r:b","kind":"image"}]}]}""")
        assertEquals(listOf(false, null), review.options[0].shots.map { it.preview })
    }

    @Test fun shotsReadTheAgentsMarksAndMedia() {
        val review = read("""{"id":"r","title":"T","status":"pending","revision":0,"draft":{"notes":{}},"options":[{"id":"A","title":"A","shots":[{"src":"review:r:a","kind":"video","media":"review:r:m","marks":[{"kind":"circle","box":[0.1,0.2,0.3,0.4],"note":"this","ink":"rose"},{"kind":"arrow","box":"bad"},{"kind":"underline","box":[0.1,0.2,0.3]},{"kind":"star","box":[0,0,1,1]}]},{"src":"review:r:b","kind":"page"}]}]}""")
        val shot = review.options[0].shots[0]
        assertEquals("review:r:m", shot.media)
        assertTrue(shot.isVideo)
        // A bad box is dropped, not the review; an unknown kind is kept for the pane to skip.
        assertEquals(listOf("circle", "star"), shot.marks?.map { it.kind })
        assertEquals(PhoneDesignReview.AgentMark("circle", listOf(0.1, 0.2, 0.3, 0.4), "this", "rose"), shot.marks?.first())
        assertNull(review.options[0].shots[1].marks)
        assertNull(review.options[0].shots[1].media)
        assertEquals(listOf("review:r:a", "review:r:b", "review:r:m"), review.sources)
    }

    @Test fun draftArgumentsCarryMarksOnlyWhenThereAreSome() {
        val review = review()
        var draft = DesignReviewDraft(reply = "Look here")
        assertNull(draft.arguments["marks"])
        draft = draft.copy(marks = emptyList())
        assertNull(draft.arguments["marks"])
        draft = draft.copy(marks = listOf(mark(2, box = listOf(0.5, 0.5, 0.9, 0.9)), mark(1, box = listOf(0.0, 0.0, 0.2, 0.2), storageId = "kg2")))
        assertTrue(draft.canSend(review))
        assertEquals(3, draft.nextMarkNumber)
        val marks = draft.arguments["marks"] as JsonArray
        assertEquals(
            JsonArray(listOf(
                buildJsonObject {
                    put("n", 1); put("kind", "circle"); put("optionId", "A"); put("shot", 0)
                    put("box", JsonArray(listOf(0.0, 0.0, 0.2, 0.2).map(::JsonPrimitive))); put("storageId", "kg2")
                },
                buildJsonObject {
                    put("n", 2); put("kind", "circle"); put("optionId", "A"); put("shot", 0)
                    put("box", JsonArray(listOf(0.5, 0.5, 0.9, 0.9).map(::JsonPrimitive)))
                },
            )),
            marks,
        )
        assertEquals(JsonPrimitive("Look here"), draft.arguments["reply"])
    }

    @Test fun picksGoAsAListAndNoneOnlyWhenSet() {
        val args = DesignReviewDraft().pick("B", true).pick("A", true).arguments
        assertEquals(JsonArray(listOf(JsonPrimitive("A"), JsonPrimitive("B"))), args["pickedIds"])
        assertNull(args["pickedId"])
        assertNull(args["none"])
        assertEquals(JsonPrimitive(true), DesignReviewDraft().pickNone(true).arguments["none"])
        assertEquals(JsonPrimitive("A"), DesignReviewDraft(pickedId = "A").arguments["pickedId"])
    }

    @Test fun marksAloneCanBeSentButNotBadOnes() {
        val review = review()
        assertTrue(DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.1, 0.1, 0.4, 0.4)))).canSend(review))
        assertFalse(DesignReviewDraft(marks = listOf(mark(1, shot = 1, box = listOf(0.1, 0.1, 0.4, 0.4)))).canSend(review))
        assertFalse(DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.1, 0.1, 1.4, 0.4)))).canSend(review))
        assertFalse(DesignReviewDraft(marks = listOf(mark(0, box = listOf(0.1, 0.1, 0.4, 0.4)))).canSend(review))
        assertFalse(DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.1, 0.1, 0.4)))).canSend(review))
        // Two with one number.
        assertFalse(DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.1, 0.1, 0.4, 0.4)), mark(1, box = listOf(0.5, 0.5, 0.6, 0.6)))).marksFit(review))
    }

    @Test fun theRunnersDraftNeverBringsMarks() {
        val draft = DesignReviewDraft.read(parseJson("""{"notes":{},"marks":[{"n":1,"kind":"circle","optionId":"A","shot":0,"box":[0,0,1,1]}]}""") as JsonObject)
        assertNull(draft.marks)
    }

    @Test fun marksOnAReferenceAreRefused() {
        val review = read("""{"id":"r","title":"T","status":"pending","revision":0,"draft":{"notes":{}},"options":[{"id":"A","title":"A","shots":[{"src":"review:r:a","kind":"image"}]},{"id":"R","title":"Today","reference":true,"shots":[{"src":"review:r:b","kind":"image"}]}]}""")
        assertFalse(DesignReviewDraft(marks = listOf(mark(1, option = "R", box = listOf(0.1, 0.1, 0.4, 0.4)))).canSend(review))
        assertTrue(DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.1, 0.1, 0.4, 0.4)))).canSend(review))
    }

    @Test fun phoneMarksNumberOnFromTheMacsAndShareTheCap() {
        val review = read("""{"id":"r","title":"T","status":"pending","revision":0,"canMark":true,"draft":{"notes":{},"nextMark":18},"options":[{"id":"A","title":"A","shots":[{"src":"review:r:a","kind":"image"}]}]}""")
        assertEquals(true, review.canMark)
        var draft = review.draft
        assertEquals(18, draft.nextMark)
        assertEquals(19, draft.nextMarkNumber)
        draft = draft.copy(marks = listOf(mark(19, box = listOf(0.0, 0.0, 0.5, 0.5))))
        assertEquals(20, draft.nextMarkNumber)
        assertTrue(draft.canSend(review))
        draft = draft.copy(marks = draft.marks!! + mark(20, box = listOf(0.5, 0.5, 1.0, 1.0)))
        assertNull(draft.nextMarkNumber)
        assertTrue(draft.canSend(review))
        // A number the Mac's marks already have.
        draft = draft.copy(marks = listOf(mark(3, box = listOf(0.0, 0.0, 0.5, 0.5))))
        assertFalse(draft.canSend(review))
        draft = draft.copy(nextMark = 20, marks = null)
        assertEquals(0, draft.markCapacity)
        assertNull(draft.nextMarkNumber)
        assertEquals(1, DesignReviewDraft().nextMarkNumber)
    }

    @Test fun canMarkIsMissingFromOlderRunners() {
        val review = review()
        assertNull(review.canMark)
        assertNull(review.draft.nextMark)
    }

    @Test fun capacityIsByCountAndNumbersCanPassTwenty() {
        val review = read("""{"id":"r","title":"T","status":"pending","revision":0,"canMark":true,"draft":{"notes":{},"nextMark":25,"markCount":18},"options":[{"id":"A","title":"A","shots":[{"src":"review:r:a","kind":"image"}]}]}""")
        var draft = review.draft
        assertEquals(18, draft.markCount)
        assertEquals(2, draft.markCapacity)
        assertEquals(26, draft.nextMarkNumber)
        draft = draft.copy(marks = listOf(mark(26, box = listOf(0.0, 0.0, 0.5, 0.5))))
        assertEquals(27, draft.nextMarkNumber)
        draft = draft.copy(marks = draft.marks!! + mark(27, box = listOf(0.5, 0.5, 1.0, 1.0)))
        assertNull(draft.nextMarkNumber)
        assertTrue(draft.canSend(review))
        draft = draft.copy(marks = draft.marks!! + mark(28, box = listOf(0.2, 0.2, 0.3, 0.3)))
        assertFalse(draft.canSend(review))
    }

    @Test fun addingAndRemovingAMarkKeepTheReplyInStep() {
        val (added, m) = assertNotNull(DesignReviewDraft(nextMark = 4).addingMark("pin", "A", 0, listOf(0.5, 0.5, 0.5, 0.5), null))
        assertEquals(5, m.n)
        assertEquals("[Mark 5]", m.token)
        val withReply = added.copy(reply = "Move [Mark 5] up")
        val removed = withReply.removingMark(5)
        assertNull(removed.marks)
        assertEquals("Move up", removed.reply)
        assertNull(DesignReviewDraft(nextMark = 20).addingMark("circle", "A", 0, listOf(0.0, 0.0, 1.0, 1.0), null))
    }

    @Test fun aMarksTokenGoesAtTheCursorOrOnTheEnd() {
        assertEquals("Look [Mark 1] " to 14, ReviewReply.insert("Look", "[Mark 1]", null, null))
        assertEquals("[Mark 1] " to 9, ReviewReply.insert("", "[Mark 1]", null, null))
        assertEquals("a [Mark 2] b" to 11, ReviewReply.insert("a b", "[Mark 2]", 2, 2))
        assertEquals("ab [Mark 2] c" to 12, ReviewReply.insert("abc", "[Mark 2]", 2, 2))
        // A stale cursor past the end goes on the end.
        assertEquals("ab [Mark 2] " to 12, ReviewReply.insert("ab", "[Mark 2]", 9, 9))
    }

    @Test fun aReloadRenumbersPhoneMarksTheMacHasSinceUsed() {
        var draft = DesignReviewDraft(
            marks = listOf(mark(2, box = listOf(0.5, 0.5, 1.0, 1.0)), mark(1, box = listOf(0.0, 0.0, 0.5, 0.5))),
            reply = "See [Mark 1] and [Mark 2], not [Mark 3]",
        )
        val fresh = DesignReviewDraft(nextMark = 2, markCount = 1)
        draft = draft.takeMacMarks(fresh)
        assertEquals(2, draft.nextMark)
        assertEquals(1, draft.markCount)
        assertEquals(listOf(3, 4), draft.marks?.map { it.n })
        assertEquals(listOf(listOf(0.0, 0.0, 0.5, 0.5), listOf(0.5, 0.5, 1.0, 1.0)), draft.marks?.map { it.box })
        // [Mark 3] was the Mac's own, so it stays as written.
        assertEquals("See [Mark 3] and [Mark 4], not [Mark 3]", draft.reply)
        // Numbers already clear of the Mac's are left alone.
        assertEquals(draft, draft.takeMacMarks(fresh))
    }

    @Test fun anAnsweredReviewReopensAsTheRunnerKeepsIt() {
        var review = review()
        val mine = DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.0, 0.0, 0.5, 0.5))), reply = "[Mark 1]")
        review = review.copy(draft = review.draft.copy(nextMark = 3, markCount = 3, reply = "answered"), status = "answered")
        assertEquals(review.draft, DesignReviewDraft.reopening(review, mine))
        review = review.copy(status = "pending")
        val pending = DesignReviewDraft.reopening(review, mine)
        assertEquals(listOf(4), pending.marks?.map { it.n })
        assertEquals("[Mark 4]", pending.reply)
        assertEquals(review.draft, DesignReviewDraft.reopening(review, null))
    }

    @Test fun marksOverTheCapAfterTheMacAddsSomeAreCounted() {
        var draft = DesignReviewDraft(marks = listOf(mark(1, box = listOf(0.0, 0.0, 0.5, 0.5)), mark(2, box = listOf(0.5, 0.5, 1.0, 1.0))))
        assertEquals(0, draft.marksOver)
        draft = draft.takeMacMarks(DesignReviewDraft(nextMark = 19, markCount = 19))
        assertEquals(1, draft.marksOver)
    }

    @Test fun aCutOutIsPaddedClampedAndAtMost480Wide() {
        val crop = assertNotNull(ReviewCutOut.crop(listOf(0.5, 0.5, 0.1, 0.1), 2000, 1000))
        // Corners in either order; 0.04 each side.
        assertEquals(120, crop.x)
        assertEquals(60, crop.y)
        assertEquals(1000 - 120 + 80, crop.width)
        assertEquals(500 - 60 + 40, crop.height)
        assertEquals(480, crop.outWidth)
        val edge = assertNotNull(ReviewCutOut.crop(listOf(0.98, 0.98, 1.0, 1.0), 100, 100))
        assertEquals(94, edge.x)
        assertEquals(6, edge.width)
        assertEquals(6, edge.outWidth)
        assertNull(ReviewCutOut.crop(listOf(0.1, 0.1, 0.2), 100, 100))
    }

    @Test fun mediaTypesComeFromTheirFirstBytes() {
        fun bytes(s: String) = s.toByteArray(Charsets.ISO_8859_1)
        assertEquals("mp4", ReviewMediaType.extension(bytes("\u0000\u0000\u0000\u0018ftypisom")))
        assertEquals("mov", ReviewMediaType.extension(bytes("\u0000\u0000\u0000\u0014ftypqt  ")))
        assertEquals("m4a", ReviewMediaType.extension(bytes("\u0000\u0000\u0000 ftypM4A ")))
        assertEquals("wav", ReviewMediaType.extension(bytes("RIFF\u0000\u0000\u0000\u0000WAVE")))
        assertEquals("mp3", ReviewMediaType.extension(bytes("ID3\u0004")))
        assertEquals("mp3", ReviewMediaType.extension(byteArrayOf(0xFF.toByte(), 0xFB.toByte(), 0, 0)))
        assertEquals("aac", ReviewMediaType.extension(byteArrayOf(0xFF.toByte(), 0xF1.toByte(), 0, 0)))
        assertNull(ReviewMediaType.extension(bytes("<html>")))
        assertNull(ReviewMediaType.extension(byteArrayOf(1)))
    }

    // Several questions

    private fun several(perQuestion: Boolean = true) = read("""{"id":"r","title":"Looks","status":"pending","revision":0,"perQuestion":$perQuestion,"draft":{"notes":{}},"options":[
        {"id":"A","title":"Layout · Rows ★","question":"Layout","optionTitle":"Rows","suggested":true,"note":"Tight.\n\n**Detail:** Close up.","ownNote":"","shots":[{"src":"s","kind":"image","title":"Detail","note":"Close up."}]},
        {"id":"B","title":"Layout · Cards","question":"Layout","optionTitle":"Cards","shots":[]},
        {"id":"C","title":"Theme · Dark","question":"Theme","optionTitle":"Dark","note":"Easy on the eyes.","shots":[]},
        {"id":"D","title":"Theme · Today","question":"Theme","optionTitle":"Today","reference":true,"shots":[]}]}""")

    @Test fun questionsAreReadWithEachOptionsOwnNameAndWords() {
        val review = several()
        assertEquals(listOf("Layout", "Theme"), review.questions)
        assertTrue(review.asksSeveral)
        assertEquals(listOf("Rows", "Cards", "Dark", "Today"), review.options.map { it.name })
        assertEquals(listOf(true, false, false, false), review.options.map(review::isRecommended))
        // The shot carries its own words, so the option's joined-up note isn't shown as well.
        assertNull(review.options[0].words)
        assertEquals("Close up.", review.options[0].shots[0].note)
        assertEquals("Easy on the eyes.", review.options[2].words)
        // One with no questions names and recommends its options as before.
        val plain = review()
        assertFalse(plain.asksSeveral)
        assertEquals("First", plain.options[0].name)
        assertTrue(plain.isRecommended(plain.options[0]))
        assertNull(plain.perQuestion)
    }

    @Test fun eachQuestionTakesOnePickAndSendWaitsForAll() {
        val review = several()
        val o = review.options
        var draft = DesignReviewDraft().pick(o[0], true, review).pick(o[1], true, review)
        assertEquals(setOf("B"), draft.picks)
        assertEquals(DesignReviewDraft.Answer.Picked("Cards"), draft.answer("Layout", review))
        assertEquals(1, draft.openCount(review))
        assertFalse(draft.canSend(review))
        // Words don't stand in for an answer.
        assertFalse(draft.copy(reply = "Both?").canSend(review))
        // A reference can't be picked.
        assertEquals(draft, draft.pick(o[3], true, review))
        draft = draft.pick(o[2], true, review)
        assertEquals(setOf("B", "C"), draft.picks)
        assertEquals(0, draft.openCount(review))
        assertTrue(draft.canSend(review))
        // Taken back.
        draft = draft.pick(o[1], false, review)
        assertEquals(DesignReviewDraft.Answer.Open, draft.answer("Layout", review))
        // Two picks a Mac saved for one question read together.
        assertEquals("Rows + Cards", DesignReviewDraft(pickedIds = listOf("B", "A")).answer("Layout", review).words)
    }

    @Test fun noneOfTheseAndDecideLaterStandInForAPick() {
        val review = several()
        val o = review.options
        var draft = DesignReviewDraft().pick(o[0], true, review).skip("Layout", DesignReviewDraft.Skip.LATER, true, review)
        assertTrue(draft.picks.isEmpty())
        assertEquals(DesignReviewDraft.Answer.Later, draft.answer("Layout", review))
        // At least one is answered now.
        draft = draft.skip("Theme", DesignReviewDraft.Skip.LATER, true, review)
        assertEquals(0, draft.openCount(review))
        assertFalse(draft.canSend(review))
        draft = draft.skip("Theme", DesignReviewDraft.Skip.NONE_OF_THESE, true, review)
        assertEquals(listOf("Layout"), draft.later)
        assertEquals(listOf("Theme"), draft.noneFor)
        assertTrue(draft.canSend(review))
        assertEquals(JsonArray(listOf(JsonPrimitive("Layout"))), draft.arguments["later"])
        assertEquals(JsonArray(listOf(JsonPrimitive("Theme"))), draft.arguments["noneFor"])
        draft = draft.pick(o[2], true, review)
        assertNull(draft.noneFor)
        assertEquals(DesignReviewDraft.Answer.Picked("Dark"), draft.answer("Theme", review))
        draft = draft.skip("Layout", DesignReviewDraft.Skip.LATER, false, review)
        assertEquals(DesignReviewDraft.Answer.Open, draft.answer("Layout", review))
        assertNull(draft.arguments["later"])
        assertNull(draft.arguments["noneFor"])
        // Ones saved on the Mac are read.
        assertEquals(listOf("Theme"), DesignReviewDraft.read(parseJson("""{"notes":{},"later":["Theme"]}""") as JsonObject).later)
    }

    @Test fun aSavedNoneIsNoneOfTheseForEveryQuestion() {
        val review = several()
        val none = DesignReviewDraft(none = true)
        assertEquals(listOf("None of these", "None of these"), review.questions.map { none.answer(it, review).words })
        assertTrue(none.canSend(review))
        // Picking for one question opens the others again.
        val picked = none.pick(review.options[0], true, review)
        assertNull(picked.none)
        assertEquals(1, picked.openCount(review))
        assertNull(none.skip("Layout", DesignReviewDraft.Skip.LATER, true, review).none)
        assertNull(DesignReviewDraft(later = listOf("Layout")).pickNone(true).later)
    }

    @Test fun anOlderRunnerIsNeverSentThem() {
        val review = several(perQuestion = false)
        val draft = DesignReviewDraft().pick(review.options[0], true, review)
        assertFalse(draft.skip("Theme", DesignReviewDraft.Skip.NONE_OF_THESE, true, review).canSend(review))
        assertTrue(draft.pick(review.options[2], true, review).canSend(review))
        // Nor a question the review hasn't got.
        assertFalse(DesignReviewDraft(none = true, later = listOf("Other")).canSend(several()))
    }

    @Test fun sendSaysHowManyQuestionsAreLeft() {
        val review = several()
        var draft = DesignReviewDraft()
        assertEquals("2 to go", draft.sendLabel(review, sending = false))
        draft = draft.pick(review.options[0], true, review)
        assertEquals("1 to go", draft.sendLabel(review, sending = false))
        draft = draft.pick(review.options[2], true, review)
        assertEquals("Send", draft.sendLabel(review, sending = false))
        assertEquals("Sending…", draft.sendLabel(review, sending = true))
        assertEquals("Send", DesignReviewDraft().sendLabel(review(), sending = false))
    }

    @Test fun oneQuestionIsAnOrdinaryReview() {
        val all = several()
        val review = all.copy(options = all.options.take(2))
        assertFalse(review.asksSeveral)
        assertEquals(0, DesignReviewDraft().openCount(review))
        assertFalse(DesignReviewDraft().canSend(review))
        assertTrue(DesignReviewDraft(reply = "Neither").canSend(review))
        assertEquals(setOf("B"), DesignReviewDraft().pick(review.options[0], true, review).pick(review.options[1], true, review).picks)
    }

    @Test fun aReopenedDraftDropsWhatTheReviewNoLongerAsks() {
        val kept = DesignReviewDraft(noneFor = listOf("Theme", "Gone"), later = listOf("Layout", "Old"), notes = mapOf("Z" to "x", "A" to "y"))
        val now = DesignReviewDraft.reopening(several(), kept)
        assertEquals(listOf("Theme"), now.noneFor)
        assertEquals(listOf("Layout"), now.later)
        assertEquals(setOf("A"), now.notes.keys)
        assertTrue(now.canSend(several()))
        // A runner that doesn't take them.
        val older = DesignReviewDraft.reopening(several(perQuestion = false), kept)
        assertNull(older.noneFor)
        assertNull(older.later)
        // One question can be None of these, but not put off.
        val one = several().let { it.copy(options = it.options.take(2)) }
        val single = DesignReviewDraft.reopening(one, DesignReviewDraft(noneFor = listOf("Layout"), later = listOf("Layout")))
        assertEquals(listOf("Layout"), single.noneFor)
        assertNull(single.later)
        // The runner's own saved draft the same, and picks of options that went or became references.
        val saved = several().copy(draft = DesignReviewDraft(pickedIds = listOf("B", "D", "Gone"), later = listOf("Old")))
        assertEquals(DesignReviewDraft(pickedIds = listOf("B")), DesignReviewDraft.reopening(saved, null))
        // An answered one is as the runner keeps it.
        assertEquals(kept, DesignReviewDraft.reopening(several().copy(status = "answered", draft = kept), null))
    }

    @Test fun untickingNoneOfTheseTakesBackASavedNone() {
        val review = several()
        val open = DesignReviewDraft(none = true).skip("Layout", DesignReviewDraft.Skip.NONE_OF_THESE, false, review)
        assertNull(open.none)
        assertEquals(DesignReviewDraft.Answer.Open, open.answer("Layout", review))
        assertFalse(open.canSend(review))
    }

    @Test fun aSavedNoneShowsWithOneQuestionAndCanBeTakenBack() {
        val one = several().let { it.copy(options = it.options.take(2)) }
        for (draft in listOf(DesignReviewDraft(none = true), DesignReviewDraft(noneFor = listOf("Layout")))) {
            assertTrue(draft.saysNone(one))
            assertTrue(draft.canSend(one))
            assertFalse(draft.takingBackNone().saysNone(one))
            assertFalse(draft.takingBackNone().canSend(one))
            // Several questions say it in their own rows.
            assertFalse(draft.saysNone(several()))
        }
        assertFalse(DesignReviewDraft().saysNone(one))
    }

    @Test fun steppingGoesAQuestionAtATime() {
        val all = several()
        val o = all.options
        val mixed = all.copy(options = listOf(o[0], o[2], o[1], o[3]))
        assertEquals(listOf(0, 2, 1, 3), mixed.steps)
        assertEquals(2, mixed.optionBeside(0, 1))
        assertEquals(1, mixed.optionBeside(2, 1))
        assertEquals(2, mixed.optionBeside(1, -1))
        assertNull(mixed.optionBeside(0, -1))
        assertNull(mixed.optionBeside(3, 1))
        // One with no question comes last.
        assertEquals(listOf(1, 2, 3, 4, 0), all.copy(options = listOf(o[0].copy(id = "N", question = null)) + o).steps)
        assertEquals(listOf(0, 1), review().steps)
    }

    @Test fun aLongStrokeIsThinnedAlongAllOfIt() {
        val points = (0..1000).map { WPoint(it.toFloat(), 0f) }
        val path = assertNotNull(DrawnMark.from("circle", points, WRect(0f, 0f, 1000f, 100f), 0f)).path
        assertEquals(DrawnMark.MAX_POINTS, path.size)
        assertEquals(0.0, path.first()[0])
        assertEquals(1.0, path.last()[0])
        assertEquals(0.5, path[100][0], 0.01)
    }

    /** The sample the screenshots are taken of reads whole and can be answered. */
    @Test fun theSampleReviewReads() {
        val review = assertNotNull(DesignReviewResult.read(parseJson(javaClass.getResource("/sample-review.json")!!.readText()) as JsonObject).review)
        assertEquals(listOf("Card", "Menu"), review.questions)
        assertEquals(true, review.perQuestion)
        assertEquals(setOf("circle", "arrow", "underline", "highlight"), review.options.flatMap { it.shots }.flatMap { it.marks.orEmpty() }.map { it.kind }.toSet())
        assertEquals(1, review.options.count { it.isReference })
        assertTrue(review.options.flatMap { it.shots }.any { it.note != null })
        assertEquals("1 to go", review.draft.sendLabel(review, sending = false))
        assertTrue(review.draft.skip("Menu", DesignReviewDraft.Skip.LATER, true, review).canSend(review))
    }

    // Marks on a picture

    @Test fun aDrawingBecomesAMarkOnItsPicture() {
        val p = WRect(0f, 0f, 640f, 480f)
        val circle = listOf(WPoint(64f, 48f), WPoint(192f, 48f), WPoint(128f, 144f))
        fun round(box: List<Double>) = box.map { Math.round(it * 1000) / 1000.0 }
        val placed = assertNotNull(DrawnMark.from("circle", circle, p, 11f))
        assertEquals(listOf(0.1, 0.1, 0.3, 0.3), round(placed.box))
        assertEquals(3, placed.path.size)
        // A highlight's as thick as the marker, and nothing runs off the picture.
        assertEquals(listOf(0.0, 0.5, 1.0, 0.6), round(assertNotNull(DrawnMark.from("highlight", listOf(WPoint(-20f, 264f), WPoint(300f, 264f), WPoint(700f, 264f)), p, 24f)).box))
        // Too short, or no picture to be on.
        assertNull(DrawnMark.from("circle", circle.take(2), p, 0f))
        assertNull(DrawnMark.from("circle", circle, WRect(0f, 0f, 0f, 0f), 0f))
        assertEquals(listOf(0.5, 0.5, 0.5, 0.5), assertNotNull(DrawnMark.from("pin", listOf(WPoint(320f, 240f)), p, 0f)).box)
    }

    @Test fun anArrowLandsOnItsBoxsCentreFromTheSideWithRoom() {
        val p = WRect(0f, 0f, 360f, 200f)
        fun arrow(vararg box: Double) = ReviewDoodle.strokes(p, PhoneDesignReview.AgentMark("arrow", box.toList()), 7u)
        val left = arrow(0.1, 0.1, 0.3, 0.3)
        assertEquals(2, left.size)
        val to = left[0].curves.single()[2]
        assertEquals(72f, to.x, 1e-3f)
        assertEquals(40f, to.y, 1e-3f)
        assertEquals(WPoint(to.x + 54, to.y + 40), left[0].start)
        // Past the middle it comes from the other side.
        val right = arrow(0.8, 0.8, 0.9, 0.9)[0]
        assertTrue(right.start.x < right.curves.single()[2].x && right.start.y < right.curves.single()[2].y)
        // The head's point is where the shaft lands.
        assertEquals(to, left[1].curves[0][2])
        assertTrue(ReviewDoodle.strokes(p, PhoneDesignReview.AgentMark("star", listOf(0.0, 0.0, 1.0, 1.0)), 7u).isEmpty())
    }

    @Test fun theWobbleIsSeededAsTheMacs() {
        // mulberry32's first draws for seed 7 (option 0, shot 0, mark 0), as the Mac and the iPhone make them.
        val w = DoodleWobble(ReviewDoodle.seed(0, 0, 0))
        assertEquals(0.0117047f, w.next(), 1e-6f)
        assertEquals(0.0619583f, w.next(), 1e-6f)
        assertEquals(ReviewDoodle.circle(WRect(0f, 0f, 100f, 50f), 7u), ReviewDoodle.circle(WRect(0f, 0f, 100f, 50f), 7u))
        assertEquals(22, ReviewDoodle.circle(WRect(0f, 0f, 100f, 50f), 7u).curves.size)
    }
}
