package com.mikerosoft.threadbear.kit

import kotlinx.serialization.json.JsonObject

/** A page on the Live pages page (`phone:livePages`, API 188): one with a web copy (LivePages.swift). */
data class PhoneLivePage(
    val url: String, val title: String, val shared: Boolean, val hasTables: Boolean, val updatedAt: Double,
    /** The project it's under on the Mac (API 190). */
    val project: String? = null,
) {
    val name get() = title.ifEmpty { "Live page" }
    val slug get() = url.substringAfterLast('/')
    /** Only a web address goes to the browser or the share sheet. */
    val link get() = url.takeIf { it.startsWith("https://") }
    /** The line under the title, after its project. */
    val detail get() = (if (shared) "Shared" else "Private") + if (hasTables) " · Saves data" else ""

    companion object {
        /** Any visibility but "public" counts as private. */
        fun read(o: JsonObject) = PhoneLivePage(
            url = o.needStr("url"),
            title = o.str("title") ?: "",
            shared = o.str("visibility") == "public",
            hasTables = o.bool("hasTables") ?: false,
            updatedAt = o.num("updatedAt") ?: 0.0,
            project = o.str("project")?.ifEmpty { null },
        )

        /** The ones whose title holds every word typed, in the order they came. */
        fun matching(query: String, pages: List<PhoneLivePage>): List<PhoneLivePage> {
            val words = query.split(Regex("\\s+")).filter { it.isNotEmpty() }
            return pages.filter { page -> words.all { page.name.contains(it, ignoreCase = true) } }
        }
    }
}

/**
 * A page (`phone:livePage`): its HTML or where to fetch it, and the website's
 * frame guard. Android's web view has no switch for WebRTC, which goes round
 * every other block on the network, so the guard takes it away, and a page
 * with no guard isn't run.
 */
data class LivePageBody(val html: String?, val download: String?, val guard: String) {
    /** What the web view loads: the policy and the guard before anything the page's author wrote. */
    fun sealed(page: String): String =
        "<!doctype html>\n<meta http-equiv=\"Content-Security-Policy\" content=\"$POLICY\">\n" +
            "<meta name=\"viewport\" content=\"width=device-width, initial-scale=1\">\n<script>$guard</script>\n" +
            // The guard can't see into a shadow root made by markup, so there are none, as on the website.
            page.replace(DECLARED_SHADOW, "tbDsdOff")

    companion object {
        /** The iPhone's (LiveWebView.policy). */
        const val POLICY = "default-src 'none'; script-src 'unsafe-inline' 'unsafe-eval' blob: data:; style-src 'unsafe-inline' data:; img-src data: blob:; font-src data:; media-src data: blob:; worker-src blob:; connect-src data: blob:; frame-src 'none'; form-action 'none'; base-uri 'none'"
        /** The runner's limit (share-images.ts SHARE_IMAGE_BYTES). */
        const val MAX_BYTES = 10 * 1024 * 1024
        private val DECLARED_SHADOW = Regex("shadowrootmode", RegexOption.IGNORE_CASE)

        fun read(o: JsonObject) = LivePageBody(o.str("html"), o.str("download"), o.needStr("guard").also { require(it.isNotBlank()) })
    }
}
