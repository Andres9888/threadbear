import AVFoundation
import SwiftUI
import ThreadbearKit
import UIKit

/// A design review as the Mac's pane beside the thread shows it
/// (desktop/gpui/src/review_window/pane.rs, web/src/review-pane-host.tsx): one
/// option at a time, its shots one under the other with the agent's notes, and
/// every option small along the bottom, a question at a time. Swipe sideways
/// or tap a small picture for another option; tap its ring to pick it. It took
/// the pan-and-zoom board's place on 26 Dec 2026, as the Mac's pane had on 8 Dec.
struct ReviewPane: View {
    let review: PhoneDesignReview
    @Binding var draft: DesignReviewDraft
    /// The stills' and media's addresses by src, only ones the phone may load.
    let pictures: [String: MessageImage]
    let canMark: Bool
    let sending: Bool
    let loading: Bool
    let problem: String?
    /// Sample data: launch arguments may pose the pane for screenshots.
    let demo: Bool
    var close: () -> Void
    var allReviews: () -> Void
    var reload: () -> Void
    var send: () -> Void

    enum Tool: CaseIterable {
        case circle, highlight, pin

        var name: String {
            switch self {
            case .circle: "Circle a part"
            case .highlight: "Highlight a part"
            case .pin: "Drop a pin"
            }
        }
        var symbol: String {
            switch self {
            case .circle: "circle"
            case .highlight: "highlighter"
            case .pin: "mappin"
            }
        }
        var hint: String {
            switch self {
            case .circle: "Drag round part of a picture to circle it."
            case .highlight: "Drag over part of a picture to highlight it."
            case .pin: "Tap a picture to drop a pin."
            }
        }
    }

    /// What's opened over the pane: a page that runs, or a picture to zoom.
    private enum Cover: Identifiable {
        case page(URL, String)
        case picture(URL, String)
        var id: String {
            switch self {
            case let .page(url, _): "page:\(url)"
            case let .picture(url, _): "picture:\(url)"
            }
        }
    }

    @State private var at = 0
    /// Which way the last change of option went, for the slide.
    @State private var forward = true
    @State private var marksOn = true
    /// The agent's mark whose note was tapped with the marks off.
    @State private var hot: ReviewMarkKey?
    @State private var tool: Tool?
    @State private var markLimitHit = false
    @State private var playback = ReviewPlayback()
    @State private var cover: Cover?
    @State private var selection: TextSelection?
    /// The reply the cursor was last placed in: in any other text it points nowhere.
    @State private var cursorText: String?
    @FocusState private var replyFocused: Bool
    /// The shot a mark's chip asked for.
    @State private var wanted: ShotKey?
    @State private var posed = false
    @Environment(\.accessibilityReduceMotion) private var reduceMotion

    private var pending: Bool { review.pending }
    private var busy: Bool { sending || loading }
    private var several: Bool { review.asksSeveral }
    /// A reference is there to compare against, so nothing on it is marked.
    private var onReference: Bool { review.options.indices.contains(at) && review.options[at].reference == true }
    private var question: String? { several && review.options.indices.contains(at) ? review.options[at].question : nil }

    var body: some View {
        VStack(spacing: 0) {
            topBar
            stage
            foot
        }
        .background(Color(uiColor: .systemBackground).ignoresSafeArea())
        .onChange(of: busy) { _, now in if now { tool = nil } }
        .onChange(of: review.options) { _, options in
            cover = nil
            hot = nil
            playback.reset()
            if !options.indices.contains(at) { at = 0 }
        }
        .onDisappear { playback.stop() }
        .fullScreenCover(item: $cover) { shown in
            switch shown {
            case let .page(url, title): ReviewLivePage(url: url, title: title)
            case let .picture(url, title): PictureViewer(url: url, alt: title)
            }
        }
        .task(id: pictures.isEmpty) { await pose() }
    }

    // MARK: - Top: close, the title, marking, and the agent's marks

    private var topBar: some View {
        VStack(spacing: 4) {
            HStack(spacing: 8) {
                Button(action: close) { round("xmark") }
                    .accessibilityLabel("Close")
                if canMark && pending { Color.clear.frame(width: 36, height: 36) }
                Menu {
                    Button("All reviews", systemImage: "list.bullet", action: allReviews).disabled(busy)
                    Button("Reload review", systemImage: "arrow.clockwise", action: reload).disabled(busy)
                } label: {
                    HStack(spacing: 4) {
                        Text(review.title).font(.headline).lineLimit(1)
                        Image(systemName: "chevron.down").font(.system(size: 11, weight: .bold)).foregroundStyle(.secondary)
                    }
                    .foregroundStyle(.primary)
                    .frame(maxWidth: .infinity, minHeight: 36)
                    .contentShape(Rectangle())
                }
                .accessibilityLabel("\(review.title), more")
                .accessibilityHint("All reviews, reload")
                if canMark && pending { markMenu.disabled(onReference).opacity(onReference ? 0.35 : 1) }
                Button { marksOn.toggle(); hot = nil } label: { round(marksOn ? "pencil" : "pencil.slash", on: marksOn) }
                    .accessibilityLabel("The agent's marks")
                    .accessibilityValue(marksOn ? "On" : "Off")
                    .accessibilityHint(marksOn ? "Hides them. Tap a note to see its mark" : "Shows them on the pictures")
            }
            if let hint {
                Text(hint).font(.footnote).foregroundStyle(.secondary)
            }
        }
        .padding(.horizontal, 12)
        .padding(.vertical, 6)
    }

    private var hint: String? {
        if let tool { return tool.hint }
        return markLimitHit && draft.nextMarkNumber == nil ? "That's the most marks one answer can have." : nil
    }

    @ViewBuilder private var markMenu: some View {
        if let on = tool {
            Button { tool = nil } label: { round(on.symbol, on: true) }
                .accessibilityLabel("Stop marking")
        } else {
            Menu {
                ForEach(Tool.allCases, id: \.self) { t in
                    Button(t.name, systemImage: t.symbol) { startMarking(t) }
                }
            } label: { round("scribble") }
                .disabled(busy)
                .accessibilityLabel("Mark a picture")
        }
    }

    private func startMarking(_ t: Tool) {
        guard draft.nextMarkNumber != nil else { markLimitHit = true; return }
        markLimitHit = false
        playback.stop()
        // The cursor stays where the mark's name should go; the keyboard goes.
        replyFocused = false
        tool = t
    }

    private func round(_ symbol: String, on: Bool = false) -> some View {
        Image(systemName: symbol)
            .font(.system(size: 14, weight: .semibold))
            .foregroundStyle(on ? Color.accentColor : .primary)
            .frame(width: 36, height: 36)
            .background(Color(uiColor: .secondarySystemFill), in: Circle())
            .contentShape(Circle().inset(by: -4))
    }

    // MARK: - The option on show

    private func show(_ index: Int, shot: Int? = nil, forward ahead: Bool? = nil) {
        guard review.options.indices.contains(index) else { return }
        if index != at {
            forward = ahead ?? (index > at)
            playback.stop()
            hot = nil
            if review.options[index].reference == true { tool = nil }
            withAnimation(reduceMotion ? nil : .snappy(duration: 0.28)) { at = index }
        }
        wanted = shot.map { ShotKey(option: index, shot: $0) }
    }

    /// The next option or the last, a question's options together however they're listed.
    private func step(_ next: Bool) {
        let all = Array(review.options.indices)
        let order = several ? (review.questions + [nil]).flatMap { q in all.filter { review.options[$0].question == q } } : all
        guard let i = order.firstIndex(of: at), order.indices.contains(i + (next ? 1 : -1)) else { return }
        show(order[i + (next ? 1 : -1)], forward: next)
    }

    private var stage: some View {
        ZStack {
            if review.options.indices.contains(at) {
                optionPage(at)
                    .id(at)
                    .transition(.asymmetric(insertion: .move(edge: forward ? .trailing : .leading),
                                            removal: .move(edge: forward ? .leading : .trailing)))
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
        .clipped()
        .gesture(OptionSwipe(enabled: tool == nil) { next in step(next) })
        .accessibilityScrollAction { edge in
            if edge == .trailing { step(true) } else if edge == .leading { step(false) }
        }
    }

    private func optionPage(_ index: Int) -> some View {
        let option = review.options[index]
        return ScrollViewReader { scroller in
            ScrollView {
                VStack(alignment: .leading, spacing: 18) {
                    if index == 0, let lead = review.note {
                        MarkdownText(lead)
                            .foregroundStyle(.secondary)
                    }
                    heading(option)
                    ForEach(option.shots.indices, id: \.self) { s in
                        shotBlock(ShotKey(option: index, shot: s), option)
                            .id(s)
                    }
                    if option.shots.isEmpty, let words = option.words { MarkdownText(words) }
                }
                .frame(maxWidth: 720, alignment: .leading)
                .frame(maxWidth: .infinity)
                .padding(.horizontal, 16)
                .padding(.top, 8)
                .padding(.bottom, 24)
            }
            .scrollDisabled(tool != nil)
            .scrollDismissesKeyboard(.interactively)
            .task(id: wanted) {
                guard let key = wanted, key.option == index else { return }
                // After the slide, when the page has its size.
                try? await Task.sleep(for: .milliseconds(320))
                guard !Task.isCancelled else { return }
                withAnimation(reduceMotion ? nil : .snappy) { scroller.scrollTo(key.shot, anchor: .top) }
                wanted = nil
            }
        }
    }

    private func heading(_ option: PhoneDesignReview.Option) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(option.name).font(.title3.weight(.semibold)).accessibilityAddTraits(.isHeader)
            if option.reference == true {
                Text("Reference").font(.footnote).foregroundStyle(.secondary)
            } else if review.isRecommended(option) {
                HStack(spacing: 4) {
                    Image(systemName: "star.fill").foregroundStyle(ReviewInk.star)
                    Text("Recommended").foregroundStyle(.secondary)
                }
                .font(.footnote)
                .accessibilityElement(children: .combine)
            }
        }
    }

    private func shotBlock(_ key: ShotKey, _ option: PhoneDesignReview.Option) -> some View {
        let shot = option.shots[key.shot]
        let marks = shot.marks ?? []
        let caption = shot.title ?? (option.shots.count > 1 ? "\(key.shot + 1) of \(option.shots.count)" : nil)
        return VStack(alignment: .leading, spacing: 8) {
            if let caption { Text(caption).font(.footnote).foregroundStyle(.secondary) }
            picture(key, option)
            ForEach(marks.indices, id: \.self) { m in
                if let note = marks[m].note, !note.isEmpty { markNote(ReviewMarkKey(shot: key, mark: m), note, marks[m].ink) }
            }
            if let note = shot.note, option.ownNote != nil { MarkdownText(note) }
            if key.shot == 0, let words = option.words { MarkdownText(words) }
        }
    }

    /// The agent's words about one mark, led by a ring in its ink.
    private func markNote(_ key: ReviewMarkKey, _ note: String, _ ink: String?) -> some View {
        Button { hot = hot == key ? nil : key } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Circle().strokeBorder(ReviewInk.of(ink), lineWidth: 2.5).frame(width: 12, height: 12)
                    .alignmentGuide(.firstTextBaseline) { $0[.bottom] - 1 }
                Text(note).multilineTextAlignment(.leading)
                Spacer(minLength: 0)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .accessibilityHint("Shows its mark on the picture")
    }

    // MARK: - A picture and what's on it

    private func picture(_ key: ShotKey, _ option: PhoneDesignReview.Option) -> some View {
        let shot = option.shots[key.shot]
        let still = pictures[shot.src]
        let url = still.flatMap { URL(string: $0.url) }
        let marks = (draft.marks ?? []).filter { $0.optionId == option.id && $0.shot == key.shot }
        let shape = RoundedRectangle(cornerRadius: 10, style: .continuous)
        return ReviewStill(url: url, preview: shot.preview != false)
            .aspectRatio(aspect(still), contentMode: .fit)
            .overlay {
                if playback.current == key, shot.isVideo, let player = playback.player { PlayerLayerView(player: player) }
            }
            .overlay(alignment: .bottomLeading) {
                if playback.current == key, shot.isAudio {
                    GeometryReader { g in
                        Rectangle().fill(Color.accentColor).frame(width: g.size.width * playback.progress, height: 4)
                            .frame(maxHeight: .infinity, alignment: .bottom)
                    }
                }
            }
            .background(Color(uiColor: .secondarySystemBackground))
            .clipShape(shape)
            .overlay(shape.strokeBorder(Color(uiColor: .separator), lineWidth: 0.5))
            .overlay { if !(playback.current == key && shot.isVideo) { agentInk(key, shot.marks ?? []) } }
            .overlay { UserMarks(marks: marks) }
            .contentShape(shape)
            .onTapGesture { tapped(key, option, url) }
            .accessibilityElement()
            .accessibilityLabel(pictureLabel(option, shot))
            .accessibilityHint(shot.isVideo || shot.isAudio ? "Plays it" : "Opens it full screen")
            .accessibilityAddTraits(.isButton)
            .accessibilityAction { tapped(key, option, url) }
            .overlay(alignment: .bottomTrailing) { mediaPill(key, option).padding(8) }
            .overlay {
                if let tool, option.reference != true, !busy {
                    MarkPad(tool: tool) { kind, box, path in addMark(key, option, kind: kind, box: box, path: path) }
                }
            }
    }

    private func aspect(_ still: MessageImage?) -> CGFloat {
        if let w = still?.width, let h = still?.height, w > 0, h > 0 { return CGFloat(w) / CGFloat(h) }
        return 4 / 3
    }

    private func pictureLabel(_ option: PhoneDesignReview.Option, _ shot: PhoneDesignReview.Shot) -> String {
        let kind = shot.isVideo ? ", video" : shot.isAudio ? ", sound" : shot.kind == "page" ? ", page" : ""
        return "\(option.name): \(shot.title ?? "picture")\(kind)"
    }

    private func tapped(_ key: ShotKey, _ option: PhoneDesignReview.Option, _ url: URL?) {
        guard tool == nil else { return }
        let shot = option.shots[key.shot]
        if replyFocused { replyFocused = false; return }
        if shot.isVideo || shot.isAudio, let media = mediaURL(shot), !playback.failed.contains(key) {
            Task { await playback.toggle(key, url: media) }
        } else if let url, shot.preview != false {
            playback.stop()
            cover = .picture(url, "\(option.name), \(shot.title ?? "picture")")
        }
    }

    private func mediaURL(_ shot: PhoneDesignReview.Shot) -> URL? {
        shot.media.flatMap { pictures[$0] }.flatMap { URL(string: $0.url) }
    }

    /// Play or Pause on a video or sound, Interact on a page, or that it opens on the Mac.
    @ViewBuilder private func mediaPill(_ key: ShotKey, _ option: PhoneDesignReview.Option) -> some View {
        let shot = option.shots[key.shot]
        let page = shot.kind == "page"
        if shot.isVideo || shot.isAudio || page {
            let playing = playback.current == key && playback.playing
            let url = mediaURL(shot)
            let failed = url == nil || playback.failed.contains(key)
            Button {
                guard let url else { return }
                if page {
                    playback.stop()
                    cover = .page(url, option.name)
                } else {
                    Task { await playback.toggle(key, url: url) }
                }
            } label: {
                HStack(spacing: 6) {
                    if playback.loading == key {
                        ProgressView().controlSize(.mini).tint(.white)
                    } else {
                        Image(systemName: failed ? "desktopcomputer" : page ? "hand.tap" : playing ? "pause.fill" : shot.isAudio ? "music.note" : "play.fill")
                    }
                    Text(failed ? "Open on the Mac" : page ? "Interact" : playing ? "Pause" : "Play")
                }
                .font(.footnote.weight(.semibold))
                .foregroundStyle(.white)
                .padding(.horizontal, 12)
                .frame(height: 32)
                .background(.black.opacity(0.72), in: Capsule())
                .contentShape(Capsule().inset(by: -6))
            }
            .buttonStyle(.plain)
            .disabled(failed || tool != nil)
            .accessibilityLabel(failed ? "\(page ? "Page" : shot.isAudio ? "Sound" : "Video") opens on the Mac" : "\(page ? "Interact with" : playing ? "Pause" : "Play") \(option.name)")
        }
    }

    private func agentInk(_ key: ShotKey, _ marks: [PhoneDesignReview.AgentMark]) -> some View {
        GeometryReader { geo in
            let frame = CGRect(origin: .zero, size: geo.size)
            ForEach(marks.indices, id: \.self) { m in
                let mark = marks[m]
                let mine = hot == ReviewMarkKey(shot: key, mark: m)
                if marksOn || mine {
                    let swipe = mark.kind == "highlight"
                    let faint = marksOn && hot != nil && !mine
                    let seed = ReviewDoodle.seed(option: key.option, shot: key.shot, mark: m)
                    let width: CGFloat = swipe ? abs(frame.part(mark.box).height) * 1.05 : 2.6
                    StrokesShape(strokes: ReviewDoodle.strokes(frame, mark, seed: seed))
                        .stroke(ReviewInk.of(mark.ink).opacity((swipe ? 0.3 : 1) * (faint ? 0.25 : 1)),
                                style: StrokeStyle(lineWidth: width, lineCap: swipe ? .butt : .round, lineJoin: .round))
                }
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }

    // MARK: - Marks

    private func addMark(_ key: ShotKey, _ option: PhoneDesignReview.Option, kind: String, box: [Double], path: [[Double]]) {
        guard !busy, option.reference != true else { return }
        tool = nil
        guard let n = draft.nextMarkNumber else { markLimitHit = true; return }
        let mark = ReviewUserMark(n: n, kind: kind, optionId: option.id, shot: key.shot, box: box, path: path)
        draft.marks = (draft.marks ?? []) + [mark]
        insert(mark.token)
    }

    /// At the reply's cursor, else on the end.
    private func insert(_ token: String) {
        var text = draft.reply ?? ""
        // A stale cursor from before would land mid-word.
        if cursorText == text, let selection, case let .selection(range) = selection.indices,
           range.lowerBound >= text.startIndex, range.upperBound <= text.endIndex, range.upperBound != text.endIndex {
            let before = text[..<range.lowerBound].last
            let after = text[range.upperBound...].first
            let piece = (before == nil || before == " " || before == "\n" ? "" : " ") + token + (after == " " ? "" : " ")
            let start = text.distance(from: text.startIndex, to: range.lowerBound)
            text.replaceSubrange(range, with: piece)
            let end = text.index(text.startIndex, offsetBy: start + piece.count)
            draft.reply = text
            self.selection = TextSelection(insertionPoint: end)
        } else {
            let gap = text.isEmpty || text.hasSuffix(" ") || text.hasSuffix("\n") ? "" : " "
            selection = nil
            draft.reply = text + gap + token + " "
        }
    }

    private func remove(_ mark: ReviewUserMark) {
        guard !busy else { return }
        markLimitHit = false
        selection = nil
        draft.marks?.removeAll { $0.n == mark.n }
        if draft.marks?.isEmpty == true { draft.marks = nil }
        if let reply = draft.reply {
            let left = reply.replacingOccurrences(of: mark.token + " ", with: "").replacingOccurrences(of: mark.token, with: "")
            draft.reply = left.isEmpty ? nil : left
        }
    }

    // MARK: - Bottom: the question, its options, the reply, Send

    private var foot: some View {
        VStack(alignment: .leading, spacing: 8) {
            if let problem {
                HStack(alignment: .firstTextBaseline) {
                    Text(problem).font(.footnote).foregroundStyle(.red)
                    Spacer()
                    Button("Reload", action: reload).font(.footnote.weight(.semibold)).disabled(busy)
                }
                .accessibilityElement(children: .combine)
                .accessibilityAddTraits(.updatesFrequently)
                .padding(.horizontal, 14)
            }
            // The keyboard leaves room for little else than the picture.
            if !replyFocused {
                if let question { questionRow(question).padding(.horizontal, 14) }
                strip
            }
            Group {
                if pending {
                    markChips
                    replyRow
                } else {
                    if noneSaved { noneChip }
                    Text("This review is \(review.status). Answer it on the Mac if it's still open there.")
                        .font(.footnote)
                        .foregroundStyle(.secondary)
                }
            }
            .padding(.horizontal, 14)
        }
        .padding(.top, 10)
        .padding(.bottom, 8)
        .background(Color(uiColor: .secondarySystemBackground), ignoresSafeAreaEdges: .bottom)
        .overlay(alignment: .top) { Divider() }
    }

    private func questionRow(_ question: String) -> some View {
        let answer = draft.answer(to: question, in: review)
        return HStack(spacing: 8) {
            Text(question).font(.subheadline.weight(.semibold)).lineLimit(1).layoutPriority(1)
            Text(answer.words ?? "Pick one").font(.subheadline).foregroundStyle(.secondary).lineLimit(1)
            Spacer(minLength: 4)
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    ForEach(Array(review.questions.enumerated()), id: \.element) { i, name in questionButton(i, name, on: name == question) }
                }
            }
            .defaultScrollAnchor(.trailing)
            .frame(maxWidth: CGFloat(min(review.questions.count, 4)) * 40 - 6)
            if pending, review.perQuestion == true {
                Menu {
                    skipButton("None of these", question, .noneOfThese, on: answer == .noneOfThese)
                    skipButton("Decide later", question, .later, on: answer == .later)
                } label: {
                    Image(systemName: "ellipsis").font(.system(size: 15, weight: .semibold)).foregroundStyle(.primary)
                        .frame(width: 34, height: 34).contentShape(Rectangle().inset(by: -5))
                }
                .disabled(busy)
                .accessibilityLabel("Other answers for \(question)")
            }
        }
    }

    private func skipButton(_ title: String, _ question: String, _ how: DesignReviewDraft.Skip, on: Bool) -> some View {
        Button { draft.skip(question, how, selected: !on, in: review) } label: {
            if on { Label(title, systemImage: "checkmark") } else { Text(title) }
        }
    }

    private func questionButton(_ index: Int, _ name: String, on: Bool) -> some View {
        let answer = draft.answer(to: name, in: review)
        return Button {
            if !on, let first = review.options.firstIndex(where: { $0.question == name && draft.picks.contains($0.id) })
                ?? review.options.firstIndex(where: { $0.question == name }) { show(first) }
        } label: {
            Group {
                if answer == .open { Text("\(index + 1)") } else { Image(systemName: "checkmark") }
            }
            .font(.footnote.weight(.bold))
            .foregroundStyle(on ? Color(uiColor: .systemBackground) : answer == .open ? .primary : Color.accentColor)
            .frame(width: 34, height: 34)
            .background(on ? Color.primary : Color(uiColor: .tertiarySystemFill), in: Circle())
        }
        .buttonStyle(.plain)
        .accessibilityLabel("Question \(index + 1), \(name)")
        .accessibilityValue(answer.words ?? "Not answered")
        .accessibilityAddTraits(on ? .isSelected : [])
    }

    private var strip: some View {
        let shown = review.options.indices.filter { !several || review.options[$0].question == question }
        return ScrollViewReader { scroller in
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(alignment: .top, spacing: 10) {
                    ForEach(shown, id: \.self) { i in thumbnail(i).id(i) }
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 4)
            }
            .onChange(of: at) { _, now in withAnimation(reduceMotion ? nil : .snappy) { scroller.scrollTo(now) } }
        }
        .fixedSize(horizontal: false, vertical: true)
    }

    private func thumbnail(_ index: Int) -> some View {
        let option = review.options[index]
        let picked = draft.picks.contains(option.id)
        let on = index == at
        let shape = RoundedRectangle(cornerRadius: 8, style: .continuous)
        return VStack(alignment: .leading, spacing: 5) {
            ReviewThumb(url: option.shots.first.flatMap { pictures[$0.src] }.flatMap { URL(string: $0.url) })
                .frame(width: 104, height: 62)
                .clipShape(shape)
                .overlay(shape.strokeBorder(Color(uiColor: .separator), lineWidth: 0.5))
                .overlay(shape.inset(by: -2.5).strokeBorder(on ? Color.primary : .clear, lineWidth: 2))
            HStack(alignment: .firstTextBaseline, spacing: 3) {
                if review.isRecommended(option) { Image(systemName: "star.fill").font(.system(size: 9)).foregroundStyle(ReviewInk.star) }
                Text(option.name).font(.caption).foregroundStyle(on ? .primary : .secondary)
                    .lineLimit(2, reservesSpace: true)
            }
            .frame(width: 104, alignment: .leading)
        }
        .contentShape(Rectangle())
        .onTapGesture { show(index) }
        .accessibilityElement()
        .accessibilityLabel(option.name + (review.isRecommended(option) ? ", recommended" : "") + (option.reference == true ? ", reference" : ""))
        .accessibilityAddTraits(on ? [.isButton, .isSelected] : .isButton)
        .accessibilityAction { show(index) }
        .overlay(alignment: .topTrailing) {
            if option.reference != true, pending || picked {
                Button { draft.pick(option, selected: !picked, in: review) } label: {
                    Image(systemName: picked ? "checkmark.circle.fill" : "circle")
                        .font(.system(size: 22, weight: .medium))
                        .symbolRenderingMode(.palette)
                        .foregroundStyle(.white, picked ? Color.accentColor : .white)
                        .background(Circle().fill(.black.opacity(picked ? 0 : 0.45)))
                        .frame(width: 44, height: 44)
                        .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
                .disabled(busy || !pending)
                .offset(x: 8, y: -8)
                .accessibilityLabel("Pick \(option.name)")
                .accessibilityAddTraits(picked ? .isSelected : [])
            }
        }
    }

    private var replyRow: some View {
        let can = draft.canSend(to: review) && !busy
        return HStack(alignment: .bottom, spacing: 8) {
            TextField(several ? "Add a note for the agent" : "Add a reply",
                      text: Binding(get: { draft.reply ?? "" }, set: { draft.reply = $0.isEmpty ? nil : $0 }),
                      selection: $selection, axis: .vertical)
                .lineLimit(1...5)
                .focused($replyFocused)
                .onChange(of: selection) { cursorText = draft.reply ?? "" }
                .padding(.horizontal, 14)
                .padding(.vertical, 9)
                .background(Color(uiColor: .systemBackground), in: RoundedRectangle(cornerRadius: 20, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: 20, style: .continuous).strokeBorder(Color(uiColor: .separator), lineWidth: 0.5))
                .disabled(busy)
            Button(action: send) {
                HStack(spacing: 6) {
                    if sending { ProgressView().controlSize(.small) }
                    Text(sendLabel).font(.subheadline.weight(.semibold)).lineLimit(1)
                }
                .foregroundStyle(can ? .white : .secondary)
                .padding(.horizontal, 16)
                .frame(height: 40)
                .background(can ? Color.accentColor : Color(uiColor: .tertiarySystemFill), in: Capsule())
            }
            .buttonStyle(.plain)
            .disabled(!can)
            .accessibilityHint(draft.openQuestions(in: review) > 0 ? "Every question needs an answer first" : "")
        }
    }

    private var sendLabel: String {
        if sending { return "Sending…" }
        let open = draft.openQuestions(in: review)
        return open > 0 ? "\(open) to go" : "Send"
    }

    /// The phone's marks: the number in its blue, which option it's on.
    @ViewBuilder private var markChips: some View {
        let marks = (draft.marks ?? []).sorted { $0.n < $1.n }
        if !marks.isEmpty || noneSaved {
            ScrollView(.horizontal, showsIndicators: false) {
                HStack(spacing: 6) {
                    if noneSaved { noneChip }
                    ForEach(marks, id: \.n) { markChip($0) }
                }
            }
        }
    }

    /// None of these, saved for the whole review by an older app: no button
    /// here sets it, but Send sends it, so it shows. Several questions say it
    /// in their own rows.
    private var noneSaved: Bool { !several && (draft.none == true || !(draft.noneFor ?? []).isEmpty) }

    private var noneChip: some View {
        HStack(spacing: 0) {
            Text("None of these").font(.footnote).padding(.leading, 12).padding(.trailing, pending ? 0 : 12).frame(height: 32)
            if pending {
                Button { draft.none = nil; draft.noneFor = nil } label: {
                    Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.secondary)
                        .frame(width: 32, height: 32)
                }
                .buttonStyle(.plain)
                .disabled(busy)
                .accessibilityLabel("Take back None of these")
            }
        }
        .fixedSize()
        .background(Color(uiColor: .tertiarySystemFill), in: Capsule())
    }

    private func markChip(_ mark: ReviewUserMark) -> some View {
        let index = review.options.firstIndex { $0.id == mark.optionId }
        let name = index.map { review.options[$0].name } ?? mark.optionId
        return HStack(spacing: 0) {
            Button { if let index { show(index, shot: mark.shot) } } label: {
                HStack(spacing: 5) {
                    Text("\(mark.n)").font(.caption2.weight(.bold)).foregroundStyle(ReviewInk.mineText)
                        .frame(width: 18, height: 18).background(ReviewInk.mine, in: Circle())
                    Text(name).font(.footnote).lineLimit(1).frame(maxWidth: 150)
                }
                .padding(.leading, 7)
                .frame(height: 32)
            }
            .buttonStyle(.plain)
            .accessibilityLabel("Mark \(mark.n) on \(name)")
            .accessibilityHint("Shows the marked picture")
            Button { remove(mark) } label: {
                Image(systemName: "xmark").font(.system(size: 10, weight: .bold)).foregroundStyle(.secondary)
                    .frame(width: 32, height: 32)
            }
            .buttonStyle(.plain)
            .disabled(busy)
            .accessibilityLabel("Remove mark \(mark.n)")
        }
        .fixedSize()
        .background(ReviewInk.mine.opacity(0.16), in: Capsule())
    }

    // MARK: - Screenshots

    /// For screenshots, as a script can't tap the simulator:
    /// `-ThreadbearReviewOption <n>` opens the nth option (from 1),
    /// `-ThreadbearReviewMark` circles part of the first picture and picks it,
    /// `-ThreadbearReviewMarking` leaves the circle tool on,
    /// `-ThreadbearReviewTyping` puts the cursor in the reply, and
    /// `-ThreadbearReviewPlay` plays the first video.
    private func pose() async {
        guard demo, !posed, !pictures.isEmpty else { return }
        posed = true
        let args = ProcessInfo.processInfo.arguments
        if args.contains("-ThreadbearReviewMark"), draft.marks == nil {
            draft.reply = "Tighter, like this"
            let path = (0...24).map { i -> [Double] in
                let t = Double(i) / 24 * 2.15 * .pi - 2
                return [0.72 + cos(t) * 0.2 * (1 + 0.04 * Double(i) / 24), 0.32 + sin(t) * 0.2]
            }
            addMark(ShotKey(option: 0, shot: 0), review.options[0], kind: "circle", box: [0.52, 0.12, 0.93, 0.53], path: path)
            draft.pick(review.options[0], selected: true, in: review)
        }
        if let i = args.firstIndex(of: "-ThreadbearReviewOption"), i + 1 < args.count, let n = Int(args[i + 1]) { show(n - 1) }
        if args.contains("-ThreadbearReviewMarking") { startMarking(.circle) }
        if args.contains("-ThreadbearReviewTyping") { replyFocused = true }
        if args.contains("-ThreadbearReviewPlay"),
           let o = review.options.firstIndex(where: { $0.shots.contains { $0.isVideo && $0.media != nil } }),
           let s = review.options[o].shots.firstIndex(where: \.isVideo), let url = mediaURL(review.options[o].shots[s]) {
            show(o)
            await playback.toggle(ShotKey(option: o, shot: s), url: url)
        }
    }
}

/// The phone's own marks on one picture, as they were drawn, each with its number.
private struct UserMarks: View {
    let marks: [ReviewUserMark]

    var body: some View {
        GeometryReader { geo in
            let frame = CGRect(origin: .zero, size: geo.size)
            ForEach(marks, id: \.n) { mark in
                let part = frame.part(mark.box).standardized
                let points = (mark.path ?? []).compactMap { $0.count == 2 ? frame.at($0[0], $0[1]) : nil }
                let pin = mark.kind == "pin"
                if !pin {
                    let swipe = mark.kind == "highlight"
                    let strokes = points.count > 1 ? [ReviewStroke.through(points)] : swipe ? [ReviewDoodle.swipe(part)] : []
                    if strokes.isEmpty {
                        Path(ellipseIn: part).stroke(ReviewInk.mine, lineWidth: MarkPad.pen)
                    } else {
                        StrokesShape(strokes: strokes)
                            .stroke(ReviewInk.mine.opacity(swipe ? 0.38 : 1),
                                    style: StrokeStyle(lineWidth: swipe ? max(part.height * 0.85, 4) : MarkPad.pen, lineCap: .round, lineJoin: .round))
                    }
                }
                let spot = pin ? (points.first ?? part.origin) : part.origin
                Text("\(mark.n)")
                    .font(.system(size: 13, weight: .bold))
                    .foregroundStyle(ReviewInk.mineText)
                    .frame(width: 24, height: 24)
                    .background(ReviewInk.mine, in: UnevenRoundedRectangle(topLeadingRadius: 12, bottomLeadingRadius: pin ? 3 : 12, bottomTrailingRadius: 12, topTrailingRadius: 12))
                    .shadow(color: .black.opacity(0.35), radius: 2, y: 1)
                    .offset(x: pin ? spot.x : spot.x - 12, y: pin ? spot.y - 24 : spot.y - 12)
            }
        }
        .allowsHitTesting(false)
        .accessibilityHidden(true)
    }
}

/// Over a picture while a tool is on: one finger draws, and lifting it makes
/// the mark. A circle or highlight too small to mean anything makes none.
private struct MarkPad: View {
    static let pen: CGFloat = 3
    static let marker: CGFloat = 20
    let tool: ReviewPane.Tool
    var done: (_ kind: String, _ box: [Double], _ path: [[Double]]) -> Void
    @State private var points: [CGPoint] = []
    /// True from a stroke's start until it ends or the system cancels it.
    @GestureState private var live = false

    var body: some View {
        GeometryReader { geo in
            ZStack(alignment: .topLeading) {
                Color.clear.contentShape(Rectangle())
                if points.count > 1, tool != .pin {
                    let swipe = tool == .highlight
                    StrokesShape(strokes: [.through(points)])
                        .stroke(ReviewInk.mine.opacity(swipe ? 0.38 : 1),
                                style: StrokeStyle(lineWidth: swipe ? Self.marker : Self.pen, lineCap: .round, lineJoin: .round))
                }
            }
            .gesture(DragGesture(minimumDistance: 0)
                .updating($live) { _, on, _ in on = true }
                .onChanged { value in
                    guard let last = points.last else { points = [value.startLocation]; return }
                    if hypot(value.location.x - last.x, value.location.y - last.y) >= 3 { points.append(value.location) }
                }
                .onEnded { _ in
                    let drawn = points
                    points = []
                    finish(drawn, in: geo.size)
                })
            // Cancelled by the system: the next stroke starts clean.
            .onChange(of: live) { _, on in if !on { points = [] } }
        }
        .accessibilityLabel(tool.hint)
    }

    private func finish(_ drawn: [CGPoint], in size: CGSize) {
        guard let first = drawn.first, size.width > 0, size.height > 0 else { return }
        func frac(_ p: CGPoint) -> [Double] { [Double(min(1, max(0, p.x / size.width))), Double(min(1, max(0, p.y / size.height)))] }
        if tool == .pin { done("pin", frac(first) + frac(first), [frac(first)]); return }
        guard drawn.count >= 3 else { return }
        // At most 200 points, evenly from the whole stroke.
        let every = max(1, Int((Double(drawn.count) / 199).rounded(.up)))
        var thinned = stride(from: 0, to: drawn.count, by: every).map { drawn[$0] }
        if thinned.last != drawn.last, let last = drawn.last { thinned.append(last) }
        let grow: CGFloat = tool == .highlight ? Self.marker / 2 : 0
        let xs = drawn.map(\.x), ys = drawn.map(\.y)
        let a = frac(CGPoint(x: xs.min()! - grow, y: ys.min()! - grow)), b = frac(CGPoint(x: xs.max()! + grow, y: ys.max()! + grow))
        done(tool == .highlight ? "highlight" : "circle", a + b, thinned.map(frac))
    }
}

/// Sideways for the next or last option. A UIKit recognizer, as PageSwipes'
/// is, so it can decline before it starts: anything not clearly sideways stays
/// the page's scroll, and a table that can still scroll that way keeps it.
private struct OptionSwipe: UIGestureRecognizerRepresentable {
    var enabled: Bool
    var go: (_ next: Bool) -> Void

    func makeCoordinator(converter: CoordinateSpaceConverter) -> Coordinator { Coordinator() }

    func makeUIGestureRecognizer(context: Context) -> UIPanGestureRecognizer {
        let pan = UIPanGestureRecognizer()
        pan.maximumNumberOfTouches = 1
        pan.delegate = context.coordinator
        return pan
    }

    func updateUIGestureRecognizer(_ pan: UIPanGestureRecognizer, context: Context) { pan.isEnabled = enabled }

    func handleUIGestureRecognizerAction(_ pan: UIPanGestureRecognizer, context: Context) {
        let coordinator = context.coordinator
        switch pan.state {
        case .began:
            coordinator.scrolls.forEach { $0.isEnabled = false; $0.isEnabled = true }
        case .ended:
            coordinator.scrolls = []
            let x = pan.translation(in: pan.view).x, v = pan.velocity(in: pan.view).x
            // Far enough, or a flick the same way.
            if abs(x) > 70 || (abs(x) > 24 && abs(v) > 500 && (v < 0) == (x < 0)) { go(x < 0) }
        case .cancelled, .failed:
            coordinator.scrolls = []
        default: break
        }
    }

    final class Coordinator: NSObject, UIGestureRecognizerDelegate {
        var scrolls: [UIGestureRecognizer] = []

        func gestureRecognizerShouldBegin(_ recognizer: UIGestureRecognizer) -> Bool {
            guard let pan = recognizer as? UIPanGestureRecognizer, let view = pan.view else { return false }
            let velocity = pan.velocity(in: view)
            guard PageSwipe.isSideways(velocity) else { return false }
            var under = view.hitTest(pan.location(in: view), with: nil)
            while let v = under {
                if let scroller = v as? UIScrollView,
                   PageSwipe.scrollerKeeps(forward: velocity.x < 0, offset: scroller.contentOffset.x + scroller.adjustedContentInset.left,
                                           contentWidth: scroller.contentSize.width + scroller.adjustedContentInset.left + scroller.adjustedContentInset.right,
                                           width: scroller.bounds.width) { return false }
                under = v.superview
            }
            return true
        }

        func gestureRecognizer(_ recognizer: UIGestureRecognizer, shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {
            guard let scroller = other.view as? UIScrollView, other === scroller.panGestureRecognizer else { return false }
            if !scrolls.contains(where: { $0 === other }) { scrolls.append(other) }
            return true
        }
    }
}

/// Pen strokes as one shape, in the picture's own points.
nonisolated private struct StrokesShape: Shape {
    var strokes: [ReviewStroke]

    func path(in rect: CGRect) -> Path {
        let path = CGMutablePath()
        for s in strokes { s.add(to: path) }
        return Path(path)
    }
}

/// A shot's still, or why there isn't one.
private struct ReviewStill: View {
    var url: URL?
    var preview: Bool
    @State private var image: UIImage?
    /// What `image` was loaded from: another shot's never shows in its place.
    @State private var imageURL: URL?
    @State private var failed = false

    var body: some View {
        ZStack {
            Color.clear
            if let image {
                Image(uiImage: image).resizable().interpolation(.high)
            } else if !preview {
                note("photo", "No preview on the phone. Open it on the Mac.")
            } else if failed {
                note("exclamationmark.triangle", "Couldn't load this picture")
            } else if url == nil {
                note("photo", "The preview is on its way from the Mac.")
            } else {
                ProgressView()
            }
        }
        .task(id: url) {
            if imageURL != url { image = nil }
            failed = false
            guard let url, preview else { return }
            imageURL = url
            do { image = try await PictureLoader.shared.picture(url, maxPixels: ReplyPicture.maxPixels).image } catch is CancellationError {
            } catch { failed = true }
        }
    }

    private func note(_ symbol: String, _ text: String) -> some View {
        Label(text, systemImage: symbol)
            .font(.footnote)
            .foregroundStyle(.secondary)
            .padding(16)
    }
}

/// An option's first still, filling its small frame from the top.
private struct ReviewThumb: View {
    var url: URL?
    @State private var image: UIImage?
    @State private var imageURL: URL?

    var body: some View {
        Color(uiColor: .tertiarySystemFill)
            .overlay(alignment: .top) {
                if let image { Image(uiImage: image).resizable().scaledToFill() }
            }
            .task(id: url) {
                if imageURL != url { image = nil }
                guard let url else { return }
                imageURL = url
                image = try? await PictureLoader.shared.picture(url, maxPixels: ReplyPicture.maxPixels).image
            }
    }
}
