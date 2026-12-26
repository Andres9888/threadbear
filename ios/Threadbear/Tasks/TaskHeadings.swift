import SwiftUI
import ThreadbearKit

/// The headings over the List, one row that slides sideways (Mike picked it
/// over a sort button and a real table, 25 Dec 2026): a tap sorts by one,
/// another turns that round.
struct TaskHeadings: View {
    let store: TasksStore

    var body: some View {
        let sort = store.shownSort
        ScrollViewReader { proxy in
            ScrollView(.horizontal) {
                HStack(spacing: 0) {
                    ForEach(TaskColumn.allCases, id: \.self) { column in
                        heading(column, sort)
                    }
                }
                .padding(.horizontal, 8)
            }
            .scrollIndicators(.hidden)
            // The one it's sorted by, when it's past the edge. Not for newest
            // added, how the page starts: that would hide the first ones.
            .onAppear { if sort != .added { proxy.scrollTo(sort.column) } }
            .onChange(of: sort) { _, sort in withAnimation(.snappy) { proxy.scrollTo(sort.column) } }
        }
        .overlay(alignment: .bottom) { Divider() }
    }

    private func heading(_ column: TaskColumn, _ sort: TaskSort) -> some View {
        let on = column == sort.column
        let next = column.tapped(sort)
        return Button {
            store.sort(by: next)
            AccessibilityNotification.Announcement("Sorted by \(column.heading.lowercased()), \(next.way)").post()
        } label: {
            HStack(spacing: 4) {
                Text(column.heading)
                if on {
                    Image(systemName: sort.pointsUp ? "arrow.up" : "arrow.down")
                        .font(.caption.weight(.semibold))
                        .foregroundStyle(Color.accentColor)
                }
            }
            .font(.subheadline.weight(on ? .semibold : .regular))
            .foregroundStyle(on ? .primary : .secondary)
            .lineLimit(1)
            .padding(.horizontal, 11)
            .frame(minHeight: 44)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .id(column)
        .accessibilityLabel(column.heading)
        .accessibilityValue(on ? "sorted, \(sort.way)" : "")
        .accessibilityHint("Sorts \(next.way)")
        .accessibilityAddTraits(on ? .isSelected : [])
    }
}

/// The same orders in the page's menu, for the Board and Month, which have no
/// room for the headings.
struct TaskSortMenu: View {
    let store: TasksStore

    var body: some View {
        let sort = store.shownSort
        Menu("Sort by", systemImage: "arrow.up.arrow.down") {
            ForEach(TaskColumn.allCases, id: \.self) { column in
                Button { store.sort(by: column.tapped(sort)) } label: {
                    Text(column.heading)
                    if column == sort.column {
                        Text(sort.way)
                        Image(systemName: sort.pointsUp ? "arrow.up" : "arrow.down")
                    }
                }
            }
        }
    }
}
