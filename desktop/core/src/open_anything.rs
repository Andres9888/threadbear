// Open Anything, ⌘K: one box over the window that opens a thread, a panel, a
// project or one of the app's pages by name. The GPUI app's own (the Swift
// app is frozen and hasn't got it); Mike picked this design, "A, the palette",
// in thread 5d33618f's review. What it lists and in what order is worked out
// here, with no window; the box itself is gpui/src/open_anything.rs.
//
// It has a tab for each kind of thing, Threads first, and lists one at a time:
// with one list, Panels and Live pages came first and the thread Mike wanted
// was seven presses down (28 Dec 2026, thread bdb5ab30). Nothing typed: what
// was opened lately of each, then the rest. Typing: the matches.
// Threads match as the sidebar's search does (inbox::matches: title, last
// reply, the librarian's search words), archived and hibernating ones too.
use crate::highlights::Panel;
use crate::inbox::{self, fold, ThreadSummary};
use crate::live_pages::LivePage;
use crate::projects::{is_inside, Project};
use chrono::{DateTime, TimeZone};
use std::cmp::Reverse;
use std::collections::HashSet;

/// How many entries Recent keeps.
pub const RECENT_KEPT: usize = 12;
/// At most this many in a tab: it scrolls, and nobody reads further.
const SHOWN: usize = 30;

/// The box's tabs, left to right.
pub const TABS: [Kind; 5] = [
    Kind::Thread,
    Kind::Panel,
    Kind::LivePage,
    Kind::Project,
    Kind::App,
];

/// The words in the empty box.
pub const PROMPT: &str = "Open a thread, panel, project or page";

/// The app's own places: the activity bar's pages and panels, and Settings.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Page {
    Inbox,
    /// The Tasks page, while the task workspace is on.
    Tasks,
    Scheduled,
    Projects,
    Librarian,
    Recipes,
    /// The Live pages page, while the runner keeps the list.
    LivePages,
    /// The quilt over the window (quilt.rs), if the runner has one.
    Quilt,
    /// The Plugins page, while the runner has it.
    Plugins,
    /// Settings, on one of its sections (its name, "keyboard") or as it was.
    Settings(Option<String>),
    Usage,
    Updates,
}

impl Page {
    pub fn name(&self) -> String {
        match self {
            Page::Inbox => "inbox".into(),
            Page::Tasks => "tasks".into(),
            Page::Scheduled => "scheduled".into(),
            Page::Projects => "projects".into(),
            Page::Librarian => "librarian".into(),
            Page::Recipes => "recipes".into(),
            Page::LivePages => "livepages".into(),
            Page::Quilt => "quilt".into(),
            Page::Plugins => "plugins".into(),
            Page::Settings(None) => "settings".into(),
            Page::Settings(Some(tab)) => format!("settings.{tab}"),
            Page::Usage => "usage".into(),
            Page::Updates => "updates".into(),
        }
    }

    fn symbol(&self) -> &'static str {
        match self {
            Page::Inbox => "bubble.left.and.bubble.right",
            Page::Tasks => "checklist",
            Page::Scheduled => "clock",
            Page::Projects => "square.stack.3d.up",
            Page::Librarian => "books.vertical",
            Page::Recipes => "book",
            Page::LivePages => "macwindow",
            Page::Quilt => "square.grid.2x2",
            Page::Plugins => "shippingbox",
            Page::Settings(_) => "gearshape",
            Page::Usage => "gauge.with.dots.needle.33percent",
            Page::Updates => "arrow.down.circle",
        }
    }
}

/// What picking an entry opens.
#[derive(Clone, Debug, PartialEq, Eq)]
pub enum Target {
    Thread(String),
    Project(String),
    /// A patch panel: its id, the newest thread that has it from that folder
    /// (whose summary has it now, badge and all), and the project its folder
    /// is in, if any, whose page has it on the rail too.
    Panel {
        id: String,
        thread: String,
        project: Option<String>,
    },
    Page(Page),
    /// A page on the Live pages list, by its id there: Return shows it on
    /// the Live pages page, ⌘Return beside the thread.
    LivePage(String),
    /// The librarian's own row (ask_box.rs): asks which thread the words
    /// describe rather than opening anything.
    Ask,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Kind {
    Panel,
    /// An HTML page on the Live pages list (live_pages.rs).
    LivePage,
    Thread,
    Project,
    App,
    /// "Ask the librarian" and "Looking…" (ask_box.rs). The threads it finds
    /// are `Thread`s.
    Ask,
}

impl Kind {
    /// Its tab's name, or for the librarian the heading its rows go under.
    pub const fn group(self) -> &'static str {
        match self {
            Kind::Panel => "Panels",
            Kind::LivePage => crate::live_pages::TITLE,
            Kind::Thread => "Threads",
            Kind::Project => "Projects",
            Kind::App => "App",
            Kind::Ask => "Librarian",
        }
    }

    /// Its tab's icon: the left bar's where it has one.
    pub const fn symbol(self) -> &'static str {
        match self {
            Kind::Panel => "sidebar.right",
            Kind::LivePage => "macwindow",
            Kind::Thread => "bubble.left.and.bubble.right",
            Kind::Project => "square.stack.3d.up",
            Kind::App => "house",
            Kind::Ask => "sparkle",
        }
    }
}

/// One line in the box.
#[derive(Clone, Debug, PartialEq)]
pub struct Item {
    /// Unique in the box, and what Recent keeps.
    pub key: String,
    pub kind: Kind,
    pub title: String,
    /// On the right: where it's from, its state or its key.
    pub detail: String,
    /// A panel's count, as its rail button has it.
    pub badge: Option<i64>,
    /// The icon's SF Symbol name; a panel's own picture is drawn from its thread.
    pub symbol: &'static str,
    pub target: Target,
    /// How its name fits what's typed: 2 all of it, 1 its start, 0 neither
    /// (`name_fit`). The pick goes to the best of these, so "usage" picks
    /// Usage over a thread that only mentions the word, as a launcher does.
    pub named: u8,
    /// A line under the title: the librarian's words on where a thread it
    /// found is up to (ask_box.rs). None for everything else.
    pub brief: Option<String>,
    /// A thread the librarian found but wouldn't bet on, drawn dimmer.
    pub maybe: bool,
    /// Who started a thread Mike didn't (a schedule, another thread, a
    /// tool), as the sidebar says it: its symbol takes the icon's place and
    /// its words end the row's tip. None for his own and everything else.
    pub byline: Option<crate::sidebar::Byline>,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Group {
    /// The tab it's in; the librarian's (`Ask`) goes at the end of Threads.
    pub kind: Kind,
    pub items: Vec<Item>,
    /// There were more than `SHOWN`.
    pub more: bool,
    /// A line under the entries that can't be picked: the librarian finding
    /// nothing, or why it couldn't answer (ask_box.rs).
    pub note: Option<String>,
}

impl Group {
    pub const fn title(&self) -> &'static str {
        self.kind.group()
    }

    /// How many matched, as its tab says it: "8", or "30+".
    pub fn count(&self) -> String {
        format!("{}{}", self.items.len(), if self.more { "+" } else { "" })
    }
}

/// One of the app's pages, as the app offers it now: only the ones it has
/// (Scheduled needs a runner that schedules, Runners more than one runner),
/// each with its key from shortcuts.json if it has one.
#[derive(Clone, Debug, PartialEq)]
pub struct PageEntry {
    pub page: Page,
    pub title: String,
    pub shortcut: Option<String>,
}

/// Everything the box can open, built from what the app holds.
pub struct Catalog {
    panels: Vec<(Item, ThreadSummary)>,
    /// The Live pages list's pages, each with when it was last opened.
    live_pages: Vec<(Item, i64)>,
    threads: Vec<(Item, ThreadSummary)>,
    projects: Vec<Item>,
    pages: Vec<(Item, bool)>,
}

pub fn thread_key(id: &str) -> String {
    format!("thread:{id}")
}

pub fn project_key(id: &str) -> String {
    format!("project:{id}")
}

pub fn page_key(page: &Page) -> String {
    format!("page:{}", page.name())
}

pub fn live_page_key(id: &str) -> String {
    format!("livepage:{id}")
}

/// A panel's place, one entry per place however many threads have it there:
/// its project, else its patch's folder, else the thread's own folder (a
/// built-in's), with "home" for ~/.threadbear's, which every thread has.
pub fn panel_key(panel: &Panel, thread: &ThreadSummary) -> String {
    format!("panel:{}|{}", panel_origin(panel, thread).0, panel.id)
}

/// The place's key, and its folder when it has one.
fn panel_origin(panel: &Panel, thread: &ThreadSummary) -> (String, Option<String>) {
    let patch = thread.patches().into_iter().find(|p| p.id == panel.patch);
    if let Some(id) = panel
        .project_id
        .clone()
        .or_else(|| patch.as_ref().and_then(|p| p.project_id.clone()))
    {
        return (format!("project:{id}"), None);
    }
    if patch.as_ref().is_some_and(|p| p.source == "home") {
        return ("home".into(), None);
    }
    let folder = patch
        .and_then(|p| p.folder)
        .filter(|f| !f.is_empty())
        .unwrap_or_else(|| thread.cwd.clone());
    (folder.clone(), Some(folder))
}

impl Catalog {
    /// `threads` in any order; the newest of those that have a panel from a
    /// place is the one it opens on, and gives its badge.
    pub fn new<'a, Tz: TimeZone>(
        threads: impl IntoIterator<Item = &'a ThreadSummary>,
        projects: &[Project],
        pages: Vec<PageEntry>,
        settings_tabs: &[(String, String)],
        now: &DateTime<Tz>,
    ) -> Catalog {
        let now_ms = now.timestamp_millis();
        let mut all: Vec<&ThreadSummary> = threads.into_iter().collect();
        // Open threads before archived ones, then newest first: a panel opens
        // on the thread Mike's most likely still at.
        all.sort_by(|a, b| {
            a.is_archived()
                .cmp(&b.is_archived())
                .then(b.activity_ms().cmp(&a.activity_ms()))
        });
        let project_title = |id: &str| {
            projects.iter().find(|p| p.id == id).map(|p| {
                if p.title.is_empty() {
                    "Untitled project".to_owned()
                } else {
                    p.title.clone()
                }
            })
        };
        let mut seen = HashSet::new();
        let mut panels = Vec::new();
        for thread in &all {
            for panel in thread.panels() {
                let key = panel_key(&panel, thread);
                if !seen.insert(key.clone()) {
                    continue;
                }
                let (origin, folder) = panel_origin(&panel, thread);
                // On the project's page when its folder is in one: project
                // pages have their folders' panels on the rail.
                let project = origin
                    .strip_prefix("project:")
                    .map(str::to_owned)
                    .or_else(|| {
                        folder.as_deref().and_then(|f| {
                            projects
                                .iter()
                                .find(|p| p.folders.iter().any(|pf| is_inside(f, pf)))
                                .map(|p| p.id.clone())
                        })
                    });
                let detail = match (origin.strip_prefix("project:"), folder.as_deref()) {
                    (Some(id), _) => project_title(id).unwrap_or_else(|| "a project".into()),
                    (None, Some(folder)) => inbox::folder_name(folder),
                    (None, None) => "your own patches".into(),
                };
                let item = Item {
                    key,
                    kind: Kind::Panel,
                    title: panel.title.clone(),
                    detail,
                    badge: panel.badge.filter(|b| *b > 0),
                    symbol: "square.dashed",
                    target: Target::Panel {
                        id: panel.id.clone(),
                        thread: thread.id.clone(),
                        project,
                    },
                    named: 0,
                    brief: None,
                    maybe: false,
                    byline: None,
                };
                panels.push((item, (*thread).clone()));
            }
        }
        let threads = all
            .iter()
            .map(|t| {
                let title = if t.title.is_empty() {
                    "Untitled".to_owned()
                } else {
                    t.title.clone()
                };
                let item = Item {
                    key: thread_key(&t.id),
                    kind: Kind::Thread,
                    title,
                    detail: thread_detail(t, now_ms, now),
                    badge: None,
                    symbol: "text.alignleft",
                    target: Target::Thread(t.id.clone()),
                    named: 0,
                    brief: None,
                    maybe: false,
                    byline: crate::sidebar::byline(t),
                };
                (item, (*t).clone())
            })
            .collect();
        let projects = projects
            .iter()
            .map(|p| {
                let count = all
                    .iter()
                    .filter(|t| {
                        !t.is_archived() && t.projects.iter().flatten().any(|m| m.id == p.id)
                    })
                    .count();
                let detail = match count {
                    0 => String::new(),
                    1 => "1 thread".into(),
                    n => format!("{n} threads"),
                };
                let title = if p.title.is_empty() {
                    "Untitled project".to_owned()
                } else {
                    p.title.clone()
                };
                Item {
                    key: project_key(&p.id),
                    kind: Kind::Project,
                    title,
                    detail,
                    badge: None,
                    symbol: "square.stack.3d.up",
                    target: Target::Project(p.id.clone()),
                    named: 0,
                    brief: None,
                    maybe: false,
                    byline: None,
                }
            })
            .collect();
        let settings_key = pages
            .iter()
            .find(|p| p.page == Page::Settings(None))
            .and_then(|p| p.shortcut.clone());
        let mut page_items: Vec<(Item, bool)> = pages
            .into_iter()
            .map(|p| (page_item(&p.page, p.title, p.shortcut), true))
            .collect();
        // Settings' sections too, under App only: "Settings › Keyboard".
        for (name, title) in settings_tabs {
            let page = Page::Settings(Some(name.clone()));
            page_items.push((
                page_item(&page, format!("Settings › {title}"), settings_key.clone()),
                false,
            ));
        }
        Catalog {
            panels,
            live_pages: Vec::new(),
            threads,
            projects,
            pages: page_items,
        }
    }

    /// With the Live pages list's pages (live_pages.rs), found by their
    /// titles. `pages` newest first, as the list is.
    pub fn with_live_pages(mut self, pages: &[LivePage]) -> Catalog {
        self.live_pages = pages
            .iter()
            .map(|p| {
                let item = Item {
                    key: live_page_key(&p.id),
                    kind: Kind::LivePage,
                    title: p.title.clone(),
                    detail: p.detail(),
                    byline: None,
                    badge: None,
                    symbol: p.symbol(),
                    target: Target::LivePage(p.id.clone()),
                    named: 0,
                    brief: None,
                    maybe: false,
                };
                (item, p.at)
            })
            .collect();
        self
    }

    /// For a local search review only. Replay the old order on the same
    /// snapshot, before activity changes and without the eight-row cutoff.
    pub fn previous_thread_rank(&self, query: &str, item: &Item) -> Option<usize> {
        if item.kind != Kind::Thread || query.trim().is_empty() {
            return None;
        }
        let q = fold(query.trim());
        let mut matches: Vec<_> = self
            .threads
            .iter()
            .filter_map(|(i, t)| {
                let points =
                    score(&q, &fold(&i.title)).or_else(|| inbox::matches(t, &q).then_some(150))?;
                let points = points - if t.is_archived() { 50 } else { 0 };
                Some((Reverse((points, t.activity_ms())), &i.key))
            })
            .collect();
        matches.sort_by_key(|(rank, _)| *rank);
        matches
            .iter()
            .position(|(_, key)| key.as_str() == item.kept_key())
            .map(|i| i + 1)
    }

    /// What's in each tab for what's typed, in the tabs' order. A tab with
    /// nothing in it is left out.
    pub fn groups(&self, query: &str, recent: &[String]) -> Vec<Group> {
        let query = query.trim();
        let q = fold(query);
        let lists = if query.is_empty() {
            self.lately(recent)
        } else {
            self.matches(&q)
        };
        TABS.into_iter()
            .zip(lists)
            .filter(|(_, items)| !items.is_empty())
            .map(|(kind, items)| Group {
                kind,
                more: items.len() > SHOWN,
                items: items
                    .into_iter()
                    .take(SHOWN)
                    .map(|i| Item {
                        named: if query.is_empty() {
                            0
                        } else {
                            name_fit(&q, &i.title)
                        },
                        ..i.clone()
                    })
                    .collect(),
                note: None,
            })
            .collect()
    }

    /// Nothing typed: in each tab what was opened lately, then the rest as
    /// they come (threads open ones first, newest first). App is the pages
    /// in the left bar's order, without Settings' sections.
    fn lately(&self, recent: &[String]) -> [Vec<&Item>; 5] {
        [
            recent_first(recent, self.threads.iter().map(|(i, _)| i).collect()),
            recent_first(recent, self.panels.iter().map(|(i, _)| i).collect()),
            self.live_pages.iter().map(|(i, _)| i).collect(),
            recent_first(recent, self.projects.iter().collect()),
            self.pages
                .iter()
                .filter(|(_, go_to)| *go_to)
                .map(|(i, _)| i)
                .collect(),
        ]
    }

    /// What matches `q` (folded) in each tab, best first.
    fn matches(&self, q: &str) -> [Vec<&Item>; 5] {
        fn ranked(mut items: Vec<(i32, i64, &Item)>) -> Vec<&Item> {
            items.sort_by(|a, b| b.0.cmp(&a.0).then(b.1.cmp(&a.1)));
            items.into_iter().map(|(_, _, i)| i).collect()
        }
        let mut threads: Vec<_> = self
            .threads
            .iter()
            .filter_map(|(item, t)| {
                let title = fold(&item.title);
                let quality = if has_whole_words(q, &title) {
                    1200
                } else {
                    match_quality(q, &title).or_else(|| inbox::matches(t, q).then_some(150))?
                };
                Some((
                    (
                        Reverse(quality),
                        Reverse(t.activity_ms()),
                        title.chars().count(),
                    ),
                    item,
                ))
            })
            .collect();
        threads.sort_by_key(|(rank, _)| *rank);
        [
            threads.into_iter().map(|(_, i)| i).collect(),
            ranked(
                self.panels
                    .iter()
                    .filter_map(|(i, t)| {
                        best(q, &[&i.title, &i.detail]).map(|s| (s, t.activity_ms(), i))
                    })
                    .collect(),
            ),
            // By its title alone, as the Live pages page's own search has it.
            ranked(
                self.live_pages
                    .iter()
                    .filter_map(|(i, at)| best(q, &[&i.title]).map(|s| (s, *at, i)))
                    .collect(),
            ),
            ranked(
                self.projects
                    .iter()
                    .filter_map(|i| best(q, &[&i.title]).map(|s| (s, 0, i)))
                    .collect(),
            ),
            ranked(
                self.pages
                    .iter()
                    .filter_map(|(i, _)| best(q, &[&i.title]).map(|s| (s, 0, i)))
                    .collect(),
            ),
        ]
    }

    /// An entry by its key, wherever it is. Not a live page: Recent never
    /// keeps those.
    pub fn find(&self, key: &str) -> Option<Item> {
        self.panels
            .iter()
            .map(|(i, _)| i)
            .chain(self.threads.iter().map(|(i, _)| i))
            .chain(self.projects.iter())
            .chain(self.pages.iter().map(|(i, _)| i))
            .find(|i| i.key == key)
            .cloned()
    }

    /// The thread a panel's entry draws its icon from.
    pub fn panel_thread(&self, key: &str) -> Option<&ThreadSummary> {
        self.panels
            .iter()
            .find(|(i, _)| i.key == key)
            .map(|(_, t)| t)
    }
}

fn page_item(page: &Page, title: String, shortcut: Option<String>) -> Item {
    Item {
        key: page_key(page),
        kind: Kind::App,
        title,
        detail: shortcut.unwrap_or_default(),
        badge: None,
        symbol: page.symbol(),
        target: Target::Page(page.clone()),
        named: 0,
        brief: None,
        maybe: false,
        byline: None,
    }
}

/// A thread's right-hand words: archived or hibernating (and when), running,
/// else its project or folder and when it last did anything.
fn thread_detail<Tz: TimeZone>(t: &ThreadSummary, now_ms: i64, now: &DateTime<Tz>) -> String {
    let when = crate::sidebar::relative_short(t.activity_ms(), now);
    let when = if when == "now" {
        "just now".to_owned()
    } else {
        when
    };
    if t.is_archived() {
        format!("archived · {when}")
    } else if t.snoozed(now_ms) && !t.waiting_on_work() {
        "hibernating".into()
    } else if t.busy() || t.waiting_on_work() {
        "running".into()
    } else {
        format!("{} · {when}", t.place())
    }
}

/// Before the key of a thread the librarian found (ask_box.rs): the same
/// thread can be under Threads as well.
pub(crate) const FOUND_MARK: &str = "found|";

impl Item {
    /// The key Recent keeps: the same for a thread the librarian found as
    /// for that thread anywhere else.
    pub fn kept_key(&self) -> &str {
        self.key.strip_prefix(FOUND_MARK).unwrap_or(&self.key)
    }

    /// One of the threads the librarian found for a description.
    pub fn found(&self) -> bool {
        self.key.starts_with(FOUND_MARK)
    }
}

/// What's in Recent first, newest first; the rest keep their order.
fn recent_first<'a>(recent: &[String], mut items: Vec<&'a Item>) -> Vec<&'a Item> {
    let at = |i: &&Item| recent.iter().position(|key| *key == i.key);
    items.sort_by_cached_key(|i| at(i).unwrap_or(usize::MAX));
    items
}

/// The best of `score` over a few texts.
fn best(query: &str, texts: &[&str]) -> Option<i32> {
    texts.iter().filter_map(|t| score(query, &fold(t))).max()
}

/// Check both edges at every occurrence. "Buses and the bus" counts,
/// as does "night bus" for "night shuttle bus".
pub(crate) fn has_whole_words(query: &str, title: &str) -> bool {
    !query.is_empty()
        && query.split_whitespace().all(|word| {
            title.match_indices(word).any(|(at, _)| {
                !title[..at].ends_with(char::is_alphanumeric)
                    && !title[at + word.len()..].starts_with(char::is_alphanumeric)
            })
        })
}

/// Which part of the title matched, without keeping either string.
pub fn title_match_kind(query: &str, title: &str) -> &'static str {
    let q = fold(query.trim());
    let title = fold(title);
    if q == title {
        "exact"
    } else if has_whole_words(&q, &title) {
        "whole"
    } else {
        match match_quality(&q, &title) {
            Some(1000) => "prefix",
            Some(800) => "word start",
            Some(600) => "substring",
            Some(500) => "words",
            Some(_) => "letters",
            None => "other",
        }
    }
}

/// Other groups and the librarian's threshold still use the length bonus.
pub fn score(query: &str, text: &str) -> Option<i32> {
    let quality = match_quality(query, text)?;
    let length = text.chars().count().min(200) as i32;
    Some(match quality {
        0 => 0,
        1..=300 => quality - length / 10,
        _ => quality - length,
    })
}

/// How well `query` (folded) names `text` (folded): its start, a word's
/// start, anywhere in it, each of its words somewhere in it, or its letters
/// in order ("ytcm" for "yt-channel-manager"). None when it doesn't.
pub(crate) fn match_quality(query: &str, text: &str) -> Option<i32> {
    if query.is_empty() {
        return Some(0);
    }
    if text.starts_with(query) {
        return Some(1000);
    }
    if let Some(at) = text.find(query) {
        let word_start = text[..at]
            .chars()
            .last()
            .is_none_or(|c| !c.is_alphanumeric());
        return Some(if word_start { 800 } else { 600 });
    }
    let words: Vec<&str> = query.split_whitespace().collect();
    if words.len() > 1 && words.iter().all(|w| text.contains(w)) {
        return Some(500);
    }
    // Letters in order, worth less the more spread out they are.
    let mut chars = text.chars().enumerate();
    let (mut first, mut last) = (None, 0usize);
    for q in query.chars().filter(|c| !c.is_whitespace()) {
        let (i, _) = chars.by_ref().find(|(_, c)| *c == q)?;
        first.get_or_insert(i);
        last = i;
    }
    let spread = (last - first.unwrap_or(0)) as i32;
    let fits = query.chars().filter(|c| !c.is_whitespace()).count() as i32;
    // Too spread out isn't a match anyone meant.
    if spread > fits * 4 + 4 {
        return None;
    }
    Some((300 - (spread - fits) * 10).max(1))
}

/// Recent with `key` at the front, once, kept to RECENT_KEPT.
pub fn used(key: &str, recent: &[String]) -> Vec<String> {
    std::iter::once(key.to_owned())
        .chain(recent.iter().filter(|k| *k != key).cloned())
        .take(RECENT_KEPT)
        .collect()
}

/// The entries in the order the arrows go through them.
pub fn flat(groups: &[Group]) -> Vec<&Item> {
    groups.iter().flat_map(|g| g.items.iter()).collect()
}

/// How a name fits `query` (folded): 2 when it's all of it, 1 when it starts
/// with it, else 0. A Settings section goes by its own name too, the part
/// after "Settings › ".
fn name_fit(query: &str, title: &str) -> u8 {
    let title = fold(title);
    let section = title.rsplit_once("› ").map(|(_, s)| s.to_owned());
    [Some(title), section]
        .into_iter()
        .flatten()
        .map(|name| {
            if name == query {
                2
            } else {
                u8::from(name.starts_with(query))
            }
        })
        .max()
        .unwrap_or(0)
}

/// The tab to show for everything listed (`all`, the librarian's group too).
/// `keep` is the one to stay on while it has anything: gone to by hand, or
/// showing already for these words. Otherwise Threads, unless something in
/// another tab is named exactly what's typed ("usage" shows App, so Return
/// opens Usage) or no thread matches. The start of a name isn't enough: every
/// few letters start something, and the tabs would jump about as he types.
/// `answering`: the librarian is looking or has answered, under Threads.
pub fn tab_for(all: &[Group], keep: Option<Kind>, answering: bool) -> Kind {
    if let Some(keep) = keep.filter(|k| all.iter().any(|g| in_tab(g, *k))) {
        return keep;
    }
    if let Some(named) = picked(all, None).filter(|i| i.named == 2) {
        return named.kind;
    }
    // In the tabs' order, so Threads if it has any.
    all.iter()
        .map(|g| g.kind)
        .find(|kind| *kind != Kind::Ask && !answering)
        .unwrap_or(Kind::Thread)
}

/// ← or → from `tab`: the next with anything in it, round from one end to
/// the other. `all` has the librarian's group too, which is under Threads.
pub fn next_tab(all: &[Group], tab: Kind, right: bool) -> Kind {
    let at = TABS.iter().position(|k| *k == tab).unwrap_or(0);
    (1..TABS.len())
        .map(|by| if right { by } else { TABS.len() - by })
        .map(|by| TABS[(at + by) % TABS.len()])
        .find(|kind| all.iter().any(|g| in_tab(g, *kind)))
        .unwrap_or(tab)
}

/// Whether a group is listed in `tab`: its own, and the librarian's at the
/// end of Threads, as threads are all it finds.
pub fn in_tab(group: &Group, tab: Kind) -> bool {
    group.kind == tab || (tab == Kind::Thread && group.kind == Kind::Ask)
}

/// The picked entry: the one chosen if it's still listed, else the first
/// whose name fits what's typed best (`Item::named`), else the first.
pub fn picked<'a>(groups: &'a [Group], selected: Option<&str>) -> Option<&'a Item> {
    let all = flat(groups);
    // max_by_key keeps the last of equals; the first in the box should win.
    let best = || {
        // Only the top thread can win. A lower "Buses"
        // shouldn't move Return away from "Night bus" or another group.
        let first_thread = all.iter().find(|i| i.kind == Kind::Thread);
        all.iter()
            .rev()
            .filter(|i| i.kind != Kind::Thread || first_thread.is_some_and(|t| t.key == i.key))
            .max_by_key(|i| (i.named, i.named == 2 && i.kind == Kind::App))
            .filter(|i| i.named > 0)
            .copied()
    };
    selected
        .and_then(|k| all.iter().find(|i| i.key == k).copied())
        .or_else(best)
        .or_else(|| all.first().copied())
}

/// ↑ or ↓ from the picked entry, stopping at the ends as the slash
/// palette's arrows do.
pub fn step(groups: &[Group], selected: Option<&str>, down: bool) -> Option<String> {
    let all = flat(groups);
    let at = picked(groups, selected).and_then(|p| all.iter().position(|i| i.key == p.key))?;
    let next = if down {
        (at + 1).min(all.len() - 1)
    } else {
        at.saturating_sub(1)
    };
    Some(all[next].key.clone())
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;
    use serde_json::json;

    fn thread(id: &str, title: &str, cwd: &str, minutes_ago: i64) -> ThreadSummary {
        let at = Utc::now() - chrono::Duration::minutes(minutes_ago);
        serde_json::from_value(json!({ "id": id, "title": title, "cwd": cwd, "status": "idle", "lastActivityAt": at.to_rfc3339() })).unwrap()
    }

    fn with_panel(
        mut t: ThreadSummary,
        id: &str,
        title: &str,
        patch: &str,
        folder: &str,
        badge: Option<i64>,
    ) -> ThreadSummary {
        let mut panel =
            json!({ "id": id, "title": title, "kind": "url", "url": "http://x", "patch": patch });
        if let Some(b) = badge {
            panel["badge"] = json!(b);
        }
        t.panels.get_or_insert_with(Vec::new).push(panel);
        t.patches
            .get_or_insert_with(Vec::new)
            .push(json!({ "id": patch, "source": "project", "folder": folder }));
        t
    }

    fn project(id: &str, title: &str, folders: &[&str]) -> Project {
        Project {
            id: id.into(),
            title: title.into(),
            folders: folders.iter().map(|f| f.to_string()).collect(),
            ..Default::default()
        }
    }

    fn pages() -> Vec<PageEntry> {
        vec![
            PageEntry {
                page: Page::Inbox,
                title: "Inbox".into(),
                shortcut: Some("⌘1".into()),
            },
            PageEntry {
                page: Page::Scheduled,
                title: "Scheduled".into(),
                shortcut: Some("⌘2".into()),
            },
            PageEntry {
                page: Page::Settings(None),
                title: "Settings".into(),
                shortcut: Some("⌘,".into()),
            },
            PageEntry {
                page: Page::Usage,
                title: "Usage".into(),
                shortcut: None,
            },
        ]
    }

    fn tabs() -> Vec<(String, String)> {
        vec![
            ("general".into(), "General".into()),
            ("keyboard".into(), "Keyboard".into()),
            ("devices".into(), "Phone & browser".into()),
        ]
    }

    fn names(groups: &[Group]) -> Vec<&str> {
        groups.iter().map(Group::title).collect()
    }

    fn titles(g: &Group) -> Vec<&str> {
        g.items.iter().map(|i| i.title.as_str()).collect()
    }

    #[test]
    fn nothing_typed_has_what_was_opened_lately_first_in_each_tab() {
        let a = thread("a", "Plan the GPUI port", "/w/threadbear", 5);
        let b = thread("b", "Book the ferry", "/w/misc", 50);
        let mut old = thread("old", "Pick a font", "/w/misc", 90);
        old.archived_at = Some(Utc::now().to_rfc3339());
        let projects = [
            project("p", "Walkies", &[]),
            project("q", "Threadbear", &[]),
        ];
        let c = Catalog::new([&a, &b, &old], &projects, pages(), &tabs(), &Utc::now());
        let groups = c.groups(
            "",
            &[
                thread_key("old"),
                thread_key("gone"),
                page_key(&Page::Usage),
                project_key("q"),
                thread_key("b"),
            ],
        );
        assert_eq!(names(&groups), ["Threads", "Projects", "App"]);
        assert_eq!(
            titles(&groups[0]),
            ["Pick a font", "Book the ferry", "Plan the GPUI port"],
            "lately opened, then the rest; one that's gone is left out"
        );
        assert_eq!(titles(&groups[1]), ["Threadbear", "Walkies"]);
        assert_eq!(
            titles(&groups[2]),
            ["Inbox", "Scheduled", "Settings", "Usage"],
            "in the bar's order, and Settings' sections only when typed"
        );
        assert_eq!(groups[2].items[0].detail, "⌘1");
        // Nothing opened yet, and spaces are nothing typed: the newest first.
        assert_eq!(
            titles(&c.groups("  ", &[])[0]),
            ["Plan the GPUI port", "Book the ferry", "Pick a font"]
        );
        assert_eq!(tab_for(&groups, None, false), Kind::Thread);
    }

    #[test]
    fn the_box_opens_on_threads_unless_a_name_is_exactly_whats_typed() {
        // Mike's own case (28 Dec): "rav" had three panels and four live
        // pages above the thread, which was seven presses down.
        let rav = thread(
            "r",
            "Roadside coverage email to Kelsey for RAV",
            "/w/misc",
            22,
        );
        let mentions = with_panel(
            thread("m", "Check the usage graph", "/w/walkies", 90),
            "sim",
            "Simulator",
            "sim",
            "/w/travel",
            None,
        );
        let c = Catalog::new([&rav, &mentions], &[], pages(), &tabs(), &Utc::now());
        let tab = |text: &str| tab_for(&c.groups(text, &[]), None, false);
        assert_eq!(names(&c.groups("rav", &[])), ["Threads", "Panels"]);
        assert_eq!(tab("rav"), Kind::Thread);
        assert_eq!(tab("usage"), Kind::App, "a page's whole name");
        assert_eq!(tab("usag"), Kind::Thread, "only its start");
        assert_eq!(tab("simulator"), Kind::Panel);
        assert_eq!(tab("keyb"), Kind::App, "no thread matches");
        assert_eq!(tab("zzzz"), Kind::Thread, "nothing does");
        let panel_only = c.groups("simul", &[]);
        assert_eq!(tab_for(&panel_only, None, false), Kind::Panel);
        assert_eq!(
            tab_for(&panel_only, None, true),
            Kind::Thread,
            "where the librarian's answer comes"
        );
        // An offer to ask isn't worth going there for, but it's a tab to stay
        // on for someone who did.
        let mut offered = panel_only;
        offered.push(Group {
            kind: Kind::Ask,
            items: vec![],
            more: false,
            note: None,
        });
        assert_eq!(tab_for(&offered, None, false), Kind::Panel);
        let threads = Some(Kind::Thread);
        assert_eq!(tab_for(&offered, threads, false), Kind::Thread);
        // Gone to by hand, a tab stays until nothing in it matches.
        let app = Some(Kind::App);
        assert_eq!(tab_for(&c.groups("usag", &[]), app, false), Kind::App);
        assert_eq!(tab_for(&c.groups("rav", &[]), app, false), Kind::Thread);
    }

    #[test]
    fn left_and_right_go_round_the_tabs_with_anything_in_them() {
        let t = with_panel(
            thread("t", "Settings tabs", "/w/x", 1),
            "s",
            "Settings board",
            "s",
            "/w/x",
            None,
        );
        let c = Catalog::new([&t], &[], pages(), &tabs(), &Utc::now());
        let mut all = c.groups("settings", &[]);
        assert_eq!(names(&all), ["Threads", "Panels", "App"]);
        assert_eq!(next_tab(&all, Kind::Thread, true), Kind::Panel);
        assert_eq!(
            next_tab(&all, Kind::Panel, true),
            Kind::App,
            "past two empty"
        );
        assert_eq!(next_tab(&all, Kind::App, true), Kind::Thread);
        assert_eq!(next_tab(&all, Kind::Thread, false), Kind::App);
        // No thread of its own, but the librarian's row is under Threads.
        all.remove(0);
        assert_eq!(next_tab(&all, Kind::App, true), Kind::Panel);
        all.push(Group {
            kind: Kind::Ask,
            items: vec![],
            more: false,
            note: None,
        });
        assert_eq!(next_tab(&all, Kind::App, true), Kind::Thread);
        assert_eq!(next_tab(&[], Kind::Thread, true), Kind::Thread);
    }

    #[test]
    fn a_tab_says_when_there_are_more_than_it_lists() {
        let threads: Vec<ThreadSummary> = (0..SHOWN as i64 + 1)
            .map(|n| thread(&format!("t{n}"), "Night bus", "/w", n))
            .collect();
        let c = Catalog::new(&threads, &[], pages(), &[], &Utc::now());
        let groups = c.groups("bus", &[]);
        assert_eq!(groups[0].items.len(), SHOWN);
        assert_eq!(groups[0].count(), "30+");
        assert_eq!(c.groups("inbox", &[])[0].count(), "1");
    }

    #[test]
    fn typing_groups_threads_panels_projects_and_the_app() {
        let yt = with_panel(
            thread("y", "YouTube management patch", "/w/yt-channel-manager", 60),
            "yt.comments",
            "YouTube comments",
            "yt",
            "/w/yt-channel-manager",
            Some(4),
        );
        let other = thread("n", "Nipunn video: YouTube title test", "/w/videos", 120);
        let projects = [project("p1", "Convex YouTube channel", &["/w/videos"])];
        let c = Catalog::new([&yt, &other], &projects, pages(), &tabs(), &Utc::now());
        let groups = c.groups("yout", &[]);
        assert_eq!(
            groups.iter().map(|g| g.title()).collect::<Vec<_>>(),
            ["Threads", "Panels", "Projects"]
        );
        assert_eq!(groups[1].items[0].title, "YouTube comments");
        assert_eq!(groups[1].items[0].badge, Some(4));
        assert_eq!(
            groups[1].items[0].detail, "yt-channel-manager",
            "which folder it's from"
        );
        assert_eq!(
            titles(&groups[0]),
            [
                "YouTube management patch",
                "Nipunn video: YouTube title test"
            ],
            "a title that starts with it first"
        );
        assert_eq!(groups[2].items[0].detail, "", "no open threads in it");
    }

    #[test]
    fn live_pages_are_found_by_title() {
        let live = crate::live_pages::LivePage::decode_list(&serde_json::json!([
            { "id": "bbq", "title": "Christmas BBQ RSVP", "path": "/p/bbq.html", "url": "https://x/a/1", "visibility": "public",
              "threads": [], "projects": [{ "id": "p_home", "title": "Home" }], "opens": 3, "at": 200 },
            { "id": "old", "title": "BBQ shopping list", "path": "/p/list.html", "threads": [], "projects": [], "opens": 1, "at": 100 },
            { "id": "other", "title": "Garden lights 3D", "path": "/p/bbq-garden.html", "threads": [], "projects": [], "opens": 1, "at": 300 },
        ]));
        let invites = with_panel(
            thread("t", "Christmas BBQ invites", "/w/home", 60),
            "bbq.board",
            "BBQ board",
            "bbq",
            "/w/home",
            None,
        );
        let c = Catalog::new([&invites], &[], pages(), &tabs(), &Utc::now()).with_live_pages(&live);
        let groups = c.groups("bbq", &[]);
        assert_eq!(
            groups.iter().map(|g| g.title()).collect::<Vec<_>>(),
            ["Threads", "Panels", "Live pages"]
        );
        // By title only (not the path of "Garden lights 3D"); the name that
        // starts with it first, then the rest.
        assert_eq!(
            titles(&groups[2]),
            ["BBQ shopping list", "Christmas BBQ RSVP"]
        );
        let rsvp = &groups[2].items[1];
        assert_eq!(rsvp.detail, "Home · Shared");
        assert_eq!(rsvp.symbol, "globe");
        assert_eq!(rsvp.target, Target::LivePage("bbq".into()));
        assert_eq!(groups[2].items[0].detail, "Not on the web");
        // Nothing typed: all of them, as the Live pages page has them.
        let empty = c.groups("", &[]);
        assert_eq!(names(&empty), ["Threads", "Panels", "Live pages", "App"]);
        assert_eq!(empty[2].items.len(), 3);
    }

    #[test]
    fn whole_words_win_anywhere_then_activity_then_shorter_titles() {
        assert!(has_whole_words("night bus", "night shuttle bus"));
        assert!(!has_whole_words("night bus", "night buses"));
        let prefix = thread("a", "Buses", "/w", 1);
        let mut newest = thread("b", "Buses and the bus: delays", "/w", 2);
        newest.archived_at = Some(Utc::now().to_rfc3339());
        let longer = thread("c", "Bus pickup times", "/w", 10);
        let mut shorter = thread("d", "Night bus", "/w", 10);
        shorter.last_activity_at = longer.last_activity_at.clone();
        let catalog = Catalog::new(
            [&prefix, &longer, &shorter, &newest],
            &[],
            vec![],
            &[],
            &Utc::now(),
        );
        let groups = catalog.groups("BUS", &[]);
        assert_eq!(
            titles(&groups[0]),
            [
                "Buses and the bus: delays",
                "Night bus",
                "Bus pickup times",
                "Buses"
            ]
        );
        assert_eq!(picked(&groups, None).unwrap().title, newest.title);
        assert_eq!(
            catalog.previous_thread_rank("BUS", &groups[0].items[0]),
            Some(3)
        );
    }

    #[test]
    fn a_pick_below_the_old_cutoff_has_a_rank_even_if_it_was_hidden() {
        let mut rows: Vec<_> = (0..SHOWN)
            .map(|n| thread(&format!("{n}"), "Buses", "/w", 1))
            .collect();
        rows.push(thread("bus", "Take a bus", "/w", 5));
        let c = Catalog::new(&rows, &[], vec![], &[], &Utc::now());
        let groups = c.groups("bus", &[]);
        let item = picked(&groups, None).unwrap();
        assert_eq!(item.title, "Take a bus");
        assert_eq!(c.previous_thread_rank("bus", item), Some(SHOWN + 1));
    }

    #[test]
    fn return_opens_the_first_whole_word_even_over_a_title_prefix() {
        let whole = thread("w", "Take the night-bus", "/w", 60);
        let prefix = thread("p", "Busy", "/w", 1);
        let exact = thread("e", "Bus", "/w", 90);
        let catalog = Catalog::new([&prefix, &whole, &exact], &[], vec![], &[], &Utc::now());
        let groups = catalog.groups("bus", &[]);
        assert_eq!(titles(&groups[0]), ["Take the night-bus", "Bus", "Busy"]);
        assert_eq!(picked(&groups, None).unwrap().title, whole.title);
        assert_eq!(step(&groups, None, true).unwrap(), thread_key("e"));
    }

    #[test]
    fn threads_match_as_the_sidebar_search_does_archived_and_hibernating_too() {
        let mut t = thread("w", "Wisdom tooth", "/w/misc", 10);
        t.keywords = Some("dentist appointment".into());
        t.archived_at = Some(Utc::now().to_rfc3339());
        let mut h = thread("h", "Dentist bill", "/w/misc", 20);
        h.snoozed_until_restart = Some(true);
        let c = Catalog::new([&t, &h], &[], vec![], &[], &Utc::now());
        let groups = c.groups("dentist", &[]);
        assert_eq!(
            titles(&groups[0]),
            ["Dentist bill", "Wisdom tooth"],
            "named for it beats the librarian's words"
        );
        assert_eq!(groups[0].items[0].detail, "hibernating");
        assert!(groups[0].items[1].detail.starts_with("archived · "));
    }

    #[test]
    fn the_app_has_settings_sections_as_well_as_the_pages() {
        let c = Catalog::new([], &[], pages(), &tabs(), &Utc::now());
        let groups = c.groups("keyb", &[]);
        assert_eq!(groups[0].title(), "App");
        assert_eq!(groups[0].items[0].title, "Settings › Keyboard");
        assert_eq!(groups[0].items[0].detail, "⌘,");
        assert_eq!(
            groups[0].items[0].target,
            Target::Page(Page::Settings(Some("keyboard".into())))
        );
        assert_eq!(
            titles(&c.groups("phone", &[])[0]),
            ["Settings › Phone & browser"]
        );
    }

    #[test]
    fn a_panel_from_one_place_is_one_entry_on_its_newest_thread_with_its_project() {
        let old = with_panel(
            thread("old", "Older", "/w/walkies", 90),
            "convex.dashboard",
            "Convex",
            "convex",
            "/w/walkies",
            None,
        );
        let new = with_panel(
            thread("new", "Newer", "/w/walkies/app", 5),
            "convex.dashboard",
            "Convex",
            "convex",
            "/w/walkies",
            Some(2),
        );
        let elsewhere = with_panel(
            thread("e", "Else", "/w/kennel", 1),
            "convex.dashboard",
            "Convex",
            "convex",
            "/w/kennel",
            None,
        );
        let projects = [project("walk", "Walkies", &["/w/walkies"])];
        let c = Catalog::new(
            [&old, &new, &elsewhere],
            &projects,
            vec![],
            &[],
            &Utc::now(),
        );
        let panels = &c.groups("convex", &[])[0];
        assert_eq!(panels.items.len(), 2, "one per folder");
        let walkies = panels.items.iter().find(|i| i.detail == "walkies").unwrap();
        assert_eq!(
            walkies.target,
            Target::Panel {
                id: "convex.dashboard".into(),
                thread: "new".into(),
                project: Some("walk".into())
            }
        );
        assert_eq!(walkies.badge, Some(2), "the newest thread's count");
        let kennel = panels.items.iter().find(|i| i.detail == "kennel").unwrap();
        assert_eq!(
            kennel.target,
            Target::Panel {
                id: "convex.dashboard".into(),
                thread: "e".into(),
                project: None
            },
            "not in a project: its thread"
        );
    }

    /// Mike's ask: about 6 in 10 of his threads were started by something
    /// else, and the box gave no sign of which.
    #[test]
    fn a_thread_something_else_started_says_who_wherever_its_listed() {
        let mine = thread("m", "Footage upload plan", "/w/misc", 1);
        let mut daily = thread("d", "New footage from Liz", "/w/misc", 2);
        daily.schedule = Some(json!({ "id": "s1", "title": "Footage check" }));
        daily.started_by =
            Some(json!({ "kind": "schedule", "label": "Schedule", "why": "no new footage" }));
        let mut sentry = thread("s", "Footage export crashed", "/w/misc", 3);
        sentry.started_by = Some(json!({ "kind": "tool", "label": "Sentry", "icon": "ladybug" }));
        let c = Catalog::new([&mine, &daily, &sentry], &[], vec![], &[], &Utc::now());
        let found = c.groups("footage", &[]);
        let by = |title: &str| {
            let item = found[0].items.iter().find(|i| i.title == title).unwrap();
            item.byline
                .as_ref()
                .map(|b| (b.symbol.clone(), b.tip.clone()))
        };
        assert_eq!(by("Footage upload plan"), None);
        assert_eq!(
            by("New footage from Liz"),
            Some((
                "clock".into(),
                "Started by Schedule (no new footage)".into()
            ))
        );
        assert_eq!(
            by("Footage export crashed"),
            Some(("ladybug".into(), "Started by Sentry".into()))
        );
        // Before anything's typed too.
        let lately = c.groups("", &[thread_key("d")]);
        assert_eq!(lately[0].items[0].byline.as_ref().unwrap().symbol, "clock");
        // Who started it isn't searched: "schedule" would find hundreds.
        assert!(c
            .groups("schedule", &[])
            .iter()
            .all(|g| g.title() != "Threads"));
    }

    #[test]
    fn a_score_prefers_the_start_then_a_word_then_anywhere_then_letters_in_order() {
        let s = |q: &str, t: &str| score(q, t);
        assert!(s("you", "youtube") > s("you", "my youtube"));
        assert!(s("tube", "my tube") > s("tube", "youtube"));
        assert!(s("tube", "youtube") > s("ytcm", "yt-channel-manager"));
        assert!(
            s("ytcm", "yt-channel-manager").is_some(),
            "letters in order"
        );
        assert_eq!(s("zz", "youtube"), None);
        assert_eq!(
            s("ab", &format!("a{}b", "x".repeat(40))),
            None,
            "too spread out"
        );
        assert!(
            s("usage", "usage") > s("usage", "usage history"),
            "the shorter name"
        );
        assert!(s("gpui port", "plan the gpui port").is_some());
        assert!(
            s("port gpui", "plan the gpui port").is_some(),
            "each word somewhere"
        );
    }

    #[test]
    fn recent_keeps_each_once_newest_first() {
        let r = used("b", &["a".into(), "b".into(), "c".into()]);
        assert_eq!(r, ["b", "a", "c"]);
        let long: Vec<String> = (0..20).map(|i| i.to_string()).collect();
        assert_eq!(used("x", &long).len(), RECENT_KEPT);
    }

    #[test]
    fn a_page_named_for_whats_typed_is_the_pick_over_a_thread_that_mentions_it() {
        let thread_named_inbox = thread("i", "Inbox", "/w", 1);
        let c = Catalog::new([&thread_named_inbox], &[], pages(), &tabs(), &Utc::now());
        assert_eq!(
            picked(&c.groups("inbox", &[]), None).unwrap().target,
            Target::Page(Page::Inbox)
        );
        // "usage" found "Make a poster for the meetup" by its last reply, and
        // as Threads come before App it was the pick over Usage (13 Nov).
        let mut poster = thread("m", "Make a poster for the meetup", "/w/meetup", 10);
        poster.keywords = Some("check the usage rights on the photos".into());
        let c = Catalog::new([&poster], &[], pages(), &tabs(), &Utc::now());
        let groups = c.groups("usage", &[]);
        assert_eq!(
            groups.iter().map(|g| g.title()).collect::<Vec<_>>(),
            ["Threads", "App"],
            "the groups keep their order"
        );
        assert_eq!(picked(&groups, None).unwrap().title, "Usage");
        assert_eq!(
            picked(&groups, None).unwrap().title,
            picked(&c.groups("usa", &[]), None).unwrap().title,
            "the start of its name as well"
        );
        // A Settings section by its own name.
        let mut keys = thread("k", "Tidy the imports", "/w/misc", 10);
        keys.keywords = Some("keyboard".into());
        let c = Catalog::new([&keys], &[], pages(), &tabs(), &Utc::now());
        assert_eq!(
            picked(&c.groups("keyboard", &[]), None).unwrap().title,
            "Settings › Keyboard"
        );
        // The arrows still go from the top, through the thread.
        let groups = c.groups("keyboard", &[]);
        assert_eq!(step(&groups, None, false).unwrap(), thread_key("k"));
        // A thread named for it stays first, as it's first in the box.
        let named = thread("u", "Usage graph looks off", "/w/misc", 10);
        let c = Catalog::new([&named], &[], pages(), &tabs(), &Utc::now());
        assert_eq!(
            picked(&c.groups("usage g", &[]), None).unwrap().title,
            "Usage graph looks off"
        );
        assert_eq!(
            picked(&c.groups("usage", &[]), None).unwrap().title,
            "Usage",
            "but a name that's all of it wins"
        );
        assert_eq!(
            picked(&c.groups("usag", &[]), None).unwrap().title,
            "Usage graph looks off",
            "and between two starts, the first"
        );
        // Nothing named for it: the first, as before.
        assert_eq!(
            picked(&c.groups("graph", &[]), None).unwrap().title,
            "Usage graph looks off"
        );
    }

    #[test]
    fn the_arrows_move_through_a_tab_and_stop_at_the_ends() {
        let c = Catalog::new([], &[], pages(), &[], &Utc::now());
        let groups = c.groups("", &[page_key(&Page::Usage)]);
        assert_eq!(picked(&groups, None).unwrap().title, "Inbox");
        let down = step(&groups, None, true).unwrap();
        assert_eq!(down, page_key(&Page::Scheduled));
        assert_eq!(
            step(&groups, None, false).unwrap(),
            page_key(&Page::Inbox),
            "stops at the top"
        );
        let last = flat(&groups).last().unwrap().key.clone();
        assert_eq!(
            step(&groups, Some(&last), true).unwrap(),
            last,
            "stops at the bottom"
        );
        assert_eq!(
            picked(&groups, Some("page:gone")).unwrap().title,
            "Inbox",
            "a pick that's gone falls back to the first"
        );
    }
}
