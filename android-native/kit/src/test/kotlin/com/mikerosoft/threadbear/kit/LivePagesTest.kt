package com.mikerosoft.threadbear.kit

import kotlin.test.Test
import kotlin.test.assertEquals
import kotlin.test.assertFails
import kotlin.test.assertNull
import kotlin.test.assertTrue
import kotlinx.coroutines.test.runTest

class LivePagesTest {
    private fun backend(answer: String) = PhoneBackend(FakeTransport().also { t -> t.queries = { _, _ -> answer } }, "x")

    @Test fun aRowSaysWhoCanOpenItAndWhereItIs() = runTest {
        val pages = backend("""[{"url":"https://x.convex.site/a/abc","title":"Walk sharing RSVP","visibility":"public","hasTables":true,"updatedAt":1000,"project":"Dog walks"},{"url":"javascript:alert(1)","title":"","visibility":"later","hasTables":false,"updatedAt":0}]""").livePages()
        assertEquals(listOf("abc", "Shared · Saves data"), listOf(pages[0].slug, pages[0].detail))
        assertEquals(listOf("Dog walks", null), pages.map { it.project })
        assertEquals(listOf("Live page", "Private", null), listOf(pages[1].name, pages[1].detail, pages[1].link))
        assertEquals(listOf(pages[0]), PhoneLivePage.matching("rsvp  walk", pages))
        assertEquals(pages, PhoneLivePage.matching(" ", pages))
    }

    @Test fun aPageRunsBehindThePolicyAndTheGuard() = runTest {
        val body = backend("""{"html":"<p>","guard":"GUARD"}""").livePage("abc")!!
        val sealed = body.sealed("<div><template ShadowRootMode=open></template></div>")
        assertTrue(sealed.indexOf("Content-Security-Policy") < sealed.indexOf("GUARD"))
        assertTrue(sealed.indexOf("GUARD") < sealed.indexOf("<div>"))
        assertTrue(!sealed.contains("shadowrootmode", ignoreCase = true))
    }

    @Test fun aPageThatHasGoneIsNullAndOneWithNoGuardIsRefused() = runTest {
        assertNull(backend("null").livePage("abc"))
        assertFails { backend("""{"html":"<p>"}""").livePage("abc") }
        assertFails { backend("""{"html":"<p>","guard":""}""").livePage("abc") }
    }
}
