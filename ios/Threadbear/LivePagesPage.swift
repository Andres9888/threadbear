import SwiftUI
import ThreadbearKit

extension AppModel {
    var hasLivePages: Bool { isFake || (apiVersion ?? 0) >= BackendCompatibility.livePagesAPIVersion }
}

/// Every live page with a web copy, newest first, from the Inbox's bar (Mike
/// picked the fourth button there, review e5541bd6, 26 Dec 2026). The Mac's
/// list also has the files only it holds. Looking at a
/// page here doesn't count as opening it, as on the Mac.
struct LivePagesPage: View {
    @Environment(AppModel.self) private var model
    private enum Load { case loading, ready([PhoneLivePage]), failed }
    @State private var load = Load.loading
    /// A refresh that failed leaves the list it had.
    @State private var stale = false
    @State private var searching = false
    @State private var query = ""
    @FocusState private var searchFocused: Bool
    @State private var open: PhoneLivePage?

    var body: some View {
        VStack(spacing: 0) {
            header
            if searching {
                InboxSearchField(query: $query, focused: $searchFocused)
                    .onChange(of: searchFocused) { _, focused in
                        if !focused, query.isEmpty { withAnimation(.snappy) { searching = false } }
                    }
            }
            content
        }
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            ToolbarItem(placement: .principal) { Text("").accessibilityHidden(true) }
            ToolbarItem(placement: .topBarTrailing) {
                Button {
                    withAnimation(.snappy) { searching = true }
                    searchFocused = true
                } label: { Image(systemName: "magnifyingglass") }
                .accessibilityLabel("Search live pages")
            }
        }
        .navigationDestination(item: $open) { LivePageScreen(page: $0) }
        .task { if case .ready = load {} else { await refresh() } }
    }

    private var header: some View {
        HStack(alignment: .firstTextBaseline, spacing: 10) {
            Text("Live pages")
                .font(.largeTitle.bold())
                .accessibilityAddTraits(.isHeader)
            if case let .ready(pages) = load {
                Text("\(pages.count)")
                    .font(.title3)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            Spacer()
        }
        .padding(.horizontal, 16)
        .padding(.bottom, 6)
        .accessibilityElement(children: .combine)
    }

    @ViewBuilder private var content: some View {
        switch load {
        case .loading:
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        case .failed:
            ContentUnavailableView {
                Label("Couldn't load your live pages", systemImage: "exclamationmark.triangle")
            } actions: {
                Button("Try again") {
                    load = .loading
                    Task { await refresh() }
                }
            }
        case let .ready(pages):
            let shown = PhoneLivePage.matching(query, in: pages)
            List {
                if stale {
                    Label("Couldn't refresh. This is the last list.", systemImage: "exclamationmark.triangle")
                        .font(.subheadline)
                        .foregroundStyle(.secondary)
                }
                ForEach(shown) { page in row(page) }
            }
            .listStyle(.plain)
            .scrollDismissesKeyboard(.interactively)
            .refreshable { await refresh() }
            .overlay {
                if pages.isEmpty {
                    ContentUnavailableView("No live pages yet", systemImage: "macwindow", description: Text("Open a page an agent made on your Mac, and it shows up here."))
                } else if shown.isEmpty {
                    ContentUnavailableView("No pages match", systemImage: "magnifyingglass")
                }
            }
        }
    }

    private func row(_ page: PhoneLivePage) -> some View {
        Button { open = page } label: {
            HStack(spacing: 14) {
                Image(systemName: page.isShared ? "globe" : "lock")
                    .foregroundStyle(.secondary)
                    .frame(width: 22)
                    .accessibilityHidden(true)
                VStack(alignment: .leading, spacing: 2) {
                    Text(page.name).fontWeight(.medium).lineLimit(2)
                    // A long project name is what gets cut short.
                    HStack(spacing: 0) {
                        if let project = page.project { Text(project).lineLimit(1) }
                        Text((page.project == nil ? "" : " · ") + page.detail).lineLimit(1).layoutPriority(1)
                    }
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                }
                Spacer(minLength: 8)
                Text(RelativeTime.short(page.date, now: .now))
                    .font(.footnote)
                    .foregroundStyle(.secondary)
                    .monospacedDigit()
            }
            .padding(.vertical, 4)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityElement(children: .combine)
        .contextMenu {
            if let link = page.link {
                ShareLink(item: link, subject: Text(page.name))
                Link(destination: link) { Label("Open on web", systemImage: "safari") }
            }
        }
    }

    private func refresh() async {
        guard let backend = model.backend else { load = .failed; return }
        do {
            let pages = try await backend.livePages()
            load = .ready(pages)
            stale = false
            // `-ThreadbearLivePage`: start on the first page, for screenshots.
            if ProcessInfo.processInfo.arguments.contains("-ThreadbearLivePage"), open == nil { open = pages.first }
        } catch {
            if Task.isCancelled { return }
            if case .ready = load { stale = true } else { load = .failed }
        }
    }
}

/// One page, running in the same sealed view a reply's page does
/// (LiveWebView): no internet, so its saved data is only on the web.
private struct LivePageScreen: View {
    let page: PhoneLivePage
    @Environment(AppModel.self) private var model
    private enum Load { case loading, ready(String), gone, failed }
    @State private var load = Load.loading

    var body: some View {
        VStack(spacing: 0) {
            if page.hasTables, let link = page.link {
                HStack {
                    Text("Its saved data is only on the web.").foregroundStyle(.secondary)
                    Spacer()
                    Link("Open on web", destination: link)
                }
                .font(.footnote)
                .padding(.horizontal, 16)
                .padding(.vertical, 8)
            }
            switch load {
            case .loading: ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
            case let .ready(html): LiveWebView(page: html, scrolling: true).ignoresSafeArea(edges: .bottom)
            case .gone: ContentUnavailableView("This page is gone", systemImage: "macwindow", description: Text("Its web copy was removed."))
            case .failed:
                ContentUnavailableView {
                    Label("Couldn't load this page", systemImage: "exclamationmark.triangle")
                } actions: {
                    Button("Try again") {
                        load = .loading
                        Task { await fetch() }
                    }
                }
            }
        }
        .navigationTitle(page.name)
        .navigationBarTitleDisplayMode(.inline)
        .toolbar {
            if let link = page.link {
                ToolbarItem(placement: .topBarTrailing) { ShareLink(item: link, subject: Text(page.name)) }
            }
        }
        .task { if case .loading = load { await fetch() } }
    }

    private func fetch() async {
        do {
            guard let backend = model.backend else { throw URLError(.notConnectedToInternet) }
            guard let body = try await backend.livePage(slug: page.slug) else { load = .gone; return }
            if let html = body.html {
                load = .ready(html)
            } else if let url = body.download.flatMap(URL.init(string:)) {
                load = .ready(try await LivePageLoader.fetch(url))
            } else {
                load = .failed
            }
        } catch {
            // Back before it came: loading still, so coming back asks again.
            if !Task.isCancelled { load = .failed }
        }
    }
}
