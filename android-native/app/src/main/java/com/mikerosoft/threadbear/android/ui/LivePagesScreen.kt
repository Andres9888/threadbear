package com.mikerosoft.threadbear.android.ui

import android.annotation.SuppressLint
import android.content.Context
import android.content.Intent
import android.graphics.Color as AndroidColor
import android.webkit.RenderProcessGoneDetail
import android.webkit.WebResourceRequest
import android.webkit.WebResourceResponse
import android.webkit.WebSettings
import android.webkit.WebView
import android.webkit.WebViewClient
import androidx.activity.compose.BackHandler
import androidx.compose.foundation.background
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.Box
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.Spacer
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.fillMaxWidth
import androidx.compose.foundation.layout.height
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.layout.width
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.CircularProgressIndicator
import androidx.compose.material3.ExperimentalMaterial3Api
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.material3.MaterialTheme
import androidx.compose.material3.Scaffold
import androidx.compose.material3.SnackbarHost
import androidx.compose.material3.Text
import androidx.compose.material3.TextButton
import androidx.compose.material3.TopAppBar
import androidx.compose.material3.TopAppBarDefaults
import androidx.compose.material3.pulltorefresh.PullToRefreshBox
import androidx.compose.runtime.Composable
import androidx.compose.runtime.LaunchedEffect
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.text.font.FontWeight
import androidx.compose.ui.text.style.TextOverflow
import androidx.compose.ui.unit.dp
import androidx.compose.ui.viewinterop.AndroidView
import androidx.lifecycle.compose.collectAsStateWithLifecycle
import com.mikerosoft.threadbear.android.LocalModel
import com.mikerosoft.threadbear.android.LocalSnackbar
import com.mikerosoft.threadbear.kit.CappedDownload
import com.mikerosoft.threadbear.kit.LivePageBody
import com.mikerosoft.threadbear.kit.PhoneLivePage
import com.mikerosoft.threadbear.kit.RelativeTime
import java.io.ByteArrayInputStream
import java.time.Instant
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.withContext

private sealed interface PagesLoad {
    data object Loading : PagesLoad
    data object Failed : PagesLoad
    data class Ready(val pages: List<PhoneLivePage>) : PagesLoad
}

/**
 * Every live page with a web copy, newest first, from the Inbox's bar, as the
 * iPhone's (LivePagesPage.swift). A tap runs the page here, sealed.
 */
@OptIn(ExperimentalMaterial3Api::class)
@Composable
fun LivePagesScreen(back: () -> Unit) {
    val model = LocalModel.current
    val backend by model.backend.collectAsStateWithLifecycle()
    var load by remember { mutableStateOf<PagesLoad>(PagesLoad.Loading) }
    var ask by remember { mutableIntStateOf(0) }
    var refreshing by remember { mutableStateOf(false) }
    var searching by rememberSaveable { mutableStateOf(false) }
    var query by rememberSaveable { mutableStateOf("") }
    var openUrl by rememberSaveable { mutableStateOf<String?>(null) }
    val now = rememberNow()

    LaunchedEffect(backend, ask) {
        val b = backend ?: return@LaunchedEffect
        try {
            load = PagesLoad.Ready(b.livePages())
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            if (load is PagesLoad.Ready) model.note("Couldn't refresh your live pages.") else load = PagesLoad.Failed
        } finally {
            refreshing = false
        }
    }

    val pages = (load as? PagesLoad.Ready)?.pages
    pages?.find { it.url == openUrl }?.let { page ->
        LivePageView(page) { openUrl = null }
        return
    }
    fun stopSearching() { searching = false; query = "" }
    BackHandler(searching) { stopSearching() }

    Scaffold(
        snackbarHost = { SnackbarHost(LocalSnackbar.current) },
        topBar = {
            Column(Modifier.background(MaterialTheme.colorScheme.background)) {
                TopAppBar(
                    navigationIcon = { IconButton(onClick = back) { Icon(Line.Back, "Back", Modifier.size(22.dp)) } },
                    title = {
                        Row(verticalAlignment = Alignment.CenterVertically) {
                            Text("Live pages")
                            if (pages != null) {
                                Spacer(Modifier.width(10.dp))
                                Text("${pages.size}", style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                            }
                        }
                    },
                    actions = {
                        IconButton(onClick = { if (searching) stopSearching() else searching = true }) {
                            Icon(if (searching) Line.Close else Line.Search, if (searching) "Stop searching" else "Search live pages", Modifier.size(21.dp))
                        }
                    },
                    colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
                )
                if (searching) SearchField(query) { query = it }
            }
        },
    ) { inner ->
        Box(Modifier.fillMaxSize().padding(inner), contentAlignment = Alignment.Center) {
            when (val l = load) {
                PagesLoad.Loading -> CircularProgressIndicator(Modifier.size(26.dp), strokeWidth = 2.dp)
                PagesLoad.Failed -> Trouble("Couldn't load your live pages") { load = PagesLoad.Loading; ask++ }
                is PagesLoad.Ready -> {
                    val shown = remember(l, query) { PhoneLivePage.matching(query, l.pages) }
                    PullToRefreshBox(refreshing, { refreshing = true; ask++ }, Modifier.fillMaxSize()) {
                        LazyColumn(Modifier.fillMaxSize()) {
                            if (shown.isEmpty()) item {
                                Text(
                                    if (l.pages.isEmpty()) "No live pages yet. Open a page an agent made on your Mac, and it shows up here." else "No pages match.",
                                    Modifier.padding(24.dp), color = MaterialTheme.colorScheme.onSurfaceVariant,
                                )
                            }
                            items(shown, key = { it.url }) { page -> PageRow(page, now) { openUrl = page.url } }
                        }
                    }
                }
            }
        }
    }
}

@Composable
private fun PageRow(page: PhoneLivePage, now: Instant, open: () -> Unit) {
    val quiet = MaterialTheme.colorScheme.onSurfaceVariant
    Row(Modifier.fillMaxWidth().clickable(onClick = open).padding(horizontal = 20.dp, vertical = 11.dp), verticalAlignment = Alignment.CenterVertically) {
        Icon(if (page.shared) Line.Globe else Line.Lock, null, Modifier.size(19.dp), tint = quiet)
        Spacer(Modifier.width(16.dp))
        Column(Modifier.weight(1f)) {
            Text(page.name, style = MaterialTheme.typography.bodyLarge, fontWeight = FontWeight.Medium, maxLines = 2, overflow = TextOverflow.Ellipsis)
            // A long project name is what gets cut short.
            Row {
                page.project?.let { Text(it, Modifier.weight(1f, fill = false), style = MaterialTheme.typography.bodyMedium, color = quiet, maxLines = 1, overflow = TextOverflow.Ellipsis) }
                Text((if (page.project == null) "" else " · ") + page.detail, style = MaterialTheme.typography.bodyMedium, color = quiet, maxLines = 1)
            }
        }
        Spacer(Modifier.width(10.dp))
        Text(RelativeTime.short(Instant.ofEpochMilli(page.updatedAt.toLong()), now), style = MaterialTheme.typography.bodySmall, color = quiet)
    }
}

@Composable
private fun Trouble(text: String, retry: (() -> Unit)?) {
    Column(horizontalAlignment = Alignment.CenterHorizontally, modifier = Modifier.padding(32.dp)) {
        Icon(Line.Alert, null, Modifier.size(26.dp), tint = LocalSignals.current.faint)
        Spacer(Modifier.height(10.dp))
        Text(text, style = MaterialTheme.typography.titleMedium)
        if (retry != null) TextButton(onClick = retry) { Text("Try again") }
    }
}

private sealed interface PageLoad {
    data object Loading : PageLoad
    data object Gone : PageLoad
    data object Failed : PageLoad
    data class Ready(val sealed: String) : PageLoad
}

@OptIn(ExperimentalMaterial3Api::class)
@Composable
private fun LivePageView(page: PhoneLivePage, back: () -> Unit) {
    val backend by LocalModel.current.backend.collectAsStateWithLifecycle()
    val context = LocalContext.current
    var load by remember(page.url) { mutableStateOf<PageLoad>(PageLoad.Loading) }
    var ask by remember { mutableIntStateOf(0) }
    BackHandler(onBack = back)
    LaunchedEffect(page.url, backend, ask) {
        val b = backend ?: return@LaunchedEffect
        if (load !is PageLoad.Loading) return@LaunchedEffect
        load = try {
            val body = b.livePage(page.slug)
            if (body == null) PageLoad.Gone else withContext(Dispatchers.IO) {
                val html = body.html ?: String(CappedDownload.data(body.download ?: error("No page"), limit = LivePageBody.MAX_BYTES), Charsets.UTF_8)
                PageLoad.Ready(body.sealed(html))
            }
        } catch (e: CancellationException) {
            throw e
        } catch (_: Exception) {
            PageLoad.Failed
        }
    }
    Scaffold(
        topBar = {
            TopAppBar(
                navigationIcon = { IconButton(onClick = back) { Icon(Line.Back, "Back", Modifier.size(22.dp)) } },
                title = { Text(page.name, style = MaterialTheme.typography.titleMedium, maxLines = 1, overflow = TextOverflow.Ellipsis) },
                actions = {
                    page.link?.let { link ->
                        IconButton(onClick = {
                            val send = Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, link).putExtra(Intent.EXTRA_SUBJECT, page.name)
                            runCatching { context.startActivity(Intent.createChooser(send, null)) }
                        }) { Icon(Line.Share, "Share the link", Modifier.size(21.dp)) }
                    }
                },
                colors = TopAppBarDefaults.topAppBarColors(containerColor = MaterialTheme.colorScheme.background),
            )
        },
    ) { inner ->
        Column(Modifier.fillMaxSize().padding(inner)) {
            val link = page.link
            if (page.hasTables && link != null) {
                Row(Modifier.fillMaxWidth().padding(start = 20.dp, end = 8.dp), verticalAlignment = Alignment.CenterVertically) {
                    Text("Its saved data is only on the web.", Modifier.weight(1f), style = MaterialTheme.typography.bodyMedium, color = MaterialTheme.colorScheme.onSurfaceVariant)
                    TextButton(onClick = { runCatching { context.startActivity(Intent(Intent.ACTION_VIEW, android.net.Uri.parse(link))) } }) { Text("Open on web") }
                }
            }
            Box(Modifier.fillMaxSize(), contentAlignment = Alignment.Center) {
                when (val l = load) {
                    PageLoad.Loading -> CircularProgressIndicator(Modifier.size(26.dp), strokeWidth = 2.dp)
                    PageLoad.Gone -> Trouble("This page's web copy was removed", null)
                    PageLoad.Failed -> Trouble("Couldn't load this page") { load = PageLoad.Loading; ask++ }
                    is PageLoad.Ready -> AndroidView(
                        // A phone whose web view is missing or mid-update throws here.
                        factory = { c ->
                            runCatching<android.view.View> { sealedWebView(c, l.sealed) { load = PageLoad.Failed } }
                                .getOrElse { android.widget.TextView(c).apply { text = "This phone can't show web pages just now." } }
                        },
                        onRelease = { view -> (view as? WebView)?.run { stopLoading(); destroy() } },
                        modifier = Modifier.fillMaxSize(),
                    )
                }
            }
        }
    }
}

/**
 * A page with its own scripts on and nothing else of the phone's, as the
 * iPhone's LiveWebView: no network (blocked here, by the policy, and WebRTC by
 * the guard, both in LivePageBody.sealed), no files, nothing kept, nowhere to
 * go, and no boxes of its own (no WebChromeClient).
 */
@SuppressLint("SetJavaScriptEnabled")
private fun sealedWebView(context: Context, page: String, crashed: () -> Unit): WebView {
    val view = WebView(context)
    view.setBackgroundColor(AndroidColor.WHITE)
    with(view.settings) {
        javaScriptEnabled = true
        javaScriptCanOpenWindowsAutomatically = false
        setSupportMultipleWindows(false)
        blockNetworkLoads = true
        allowFileAccess = false
        allowContentAccess = false
        domStorageEnabled = false
        databaseEnabled = false
        cacheMode = WebSettings.LOAD_NO_CACHE
        mediaPlaybackRequiresUserGesture = true
        setGeolocationEnabled(false)
        saveFormData = false
    }
    view.webViewClient = object : WebViewClient() {
        override fun shouldOverrideUrlLoading(view: WebView, request: WebResourceRequest) = true

        override fun shouldInterceptRequest(view: WebView, request: WebResourceRequest): WebResourceResponse? =
            if (request.url.scheme?.lowercase() in setOf("about", "data", "blob")) null
            else WebResourceResponse("text/plain", "utf-8", 403, "Blocked", emptyMap(), ByteArrayInputStream(ByteArray(0)))

        override fun onRenderProcessGone(view: WebView, detail: RenderProcessGoneDetail): Boolean {
            crashed()
            return true
        }
    }
    view.webChromeClient = null
    view.loadDataWithBaseURL(null, page, "text/html", "utf-8", null)
    return view
}
