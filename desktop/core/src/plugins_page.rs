//! The Plugins page (docs/protocol/plugins.md): what `plugins.list` says of
//! the plugins you've added and the ones your repos suggest, read
//! forgivingly, sorted into the page's groups and put into words. The views
//! are gpui/src/plugins_page.rs, which draws a `Detail` as it is, so what's
//! tested here is what's on screen.
//!
//! Every string a plugin or a repo wrote (its name, titles, commands, why
//! it's suggested) is untrusted. `line`, `exact` and `message` are the only
//! ways one gets into what's shown: they spell out characters that hide or
//! reorder text (`open_policy::visible`), and nothing here cuts one short,
//! as a cut command could hide its end. Paths, ids and digests are kept raw
//! too, to send back as they came.
use crate::agent_plugins::{PluginEntry, TrustState};
use crate::inbox::folder_name;
use crate::new_thread::abbreviate_home;
use crate::open_policy::visible;
use chrono::{DateTime, Datelike as _, TimeZone};
use serde_json::{json, Value};

/// The page's name: the left bar's button and the list's title.
pub const TITLE: &str = "Plugins";
/// The Suggested tab with nothing on it.
pub const NO_SUGGESTIONS: &str = "None of your repos suggest a plugin just now. A repo you have a thread in can suggest its own, and they show up here. Nothing runs until you turn it on.";
/// The Installed tab with nothing on it.
pub const NONE_INSTALLED: &str = "You haven't added any plugins yet. Turn on one a repo suggests, or add a folder with a plugin in it.";
/// Under the page's name while nothing is picked.
pub const ABOUT: &str = "Plugins add buttons and side panels to your threads. Pick one on the left to see what it adds and what it can reach before you turn it on.";
/// The warning over a Full access plugin.
pub const FULL_ACCESS: &str = "Full access. It can do anything you can do on this computer.";
pub const KEEPS_UP: &str =
    "It keeps itself up to date. You'll only be asked if it wants to reach more than this.";
pub const PICK_A_PROJECT: &str = "Pick at least one project first";
const UNREAD: &str = "Threadbear hasn't finished reading it. Try again in a moment";

// ------------------------------------------------- a plugin's own words

/// A name, title or sentence as one line: runs of spaces and line breaks are
/// one space, and characters that hide or reorder text are spelled out.
pub fn line(text: &str) -> String {
    // The emoji selector only picks a picture over a glyph: gone, not spelled.
    let kept: String = text.chars().filter(|c| *c != '\u{FE0F}').collect();
    visible(&kept.split_whitespace().collect::<Vec<_>>().join(" "))
}

/// A command, page or host exactly as written, spaces and all.
pub fn exact(text: &str) -> String {
    visible(text)
}

/// A message, which can have lines of its own: each kept, the rest as `exact`.
pub fn message(text: &str) -> String {
    text.replace("\r\n", "\n")
        .split('\n')
        .map(|l| {
            visible(
                &l.replace('\t', "    ")
                    .chars()
                    .filter(|c| *c != '\u{FE0F}')
                    .collect::<String>(),
            )
        })
        .collect::<Vec<_>>()
        .join("\n")
}

/// A folder as shown, from the home folder down.
pub fn shown_path(path: &str, home: &str) -> String {
    exact(&abbreviate_home(path, home))
}

// ---------------------------------------------------------- what it sends

fn string(v: &Value, key: &str) -> Option<String> {
    v[key].as_str().filter(|s| !s.is_empty()).map(str::to_owned)
}

fn words(v: &Value, key: &str) -> Option<String> {
    string(v, key).map(|s| line(&s)).filter(|s| !s.is_empty())
}

fn list<'a>(v: &'a Value, key: &str) -> impl Iterator<Item = &'a Value> {
    v[key].as_array().into_iter().flatten()
}

fn strings(v: &Value, key: &str) -> Vec<String> {
    list(v, key)
        .filter_map(Value::as_str)
        .map(str::to_owned)
        .collect()
}

fn millis(v: &Value) -> i64 {
    v.as_i64()
        .or_else(|| v.as_f64().map(|f| f as i64))
        .unwrap_or_default()
}

/// Whether Threadbear holds it to a list, or it runs as you.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Access {
    Limited,
    Full,
}

impl Access {
    /// Anything but `limited` is Full: a word this build doesn't know could
    /// mean more, never less.
    fn decode(v: &Value) -> Option<Self> {
        match v.as_str()? {
            "limited" => Some(Self::Limited),
            _ => Some(Self::Full),
        }
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum ReachKind {
    Run,
    Git,
    Thread,
    Links,
    Prompt,
    Open,
    Page,
    Press,
    /// One a newer runner knows: its words are shown, and nothing is
    /// promised about what it leaves out.
    Other,
}

/// One thing a plugin can reach: `text`, then `code` whole.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Reach {
    pub key: String,
    pub kind: ReachKind,
    pub text: String,
    pub code: Option<String>,
}

impl Reach {
    fn decode(v: &Value) -> Option<Self> {
        let kind = match v["kind"].as_str().unwrap_or_default() {
            "run" => ReachKind::Run,
            "git" => ReachKind::Git,
            "thread" => ReachKind::Thread,
            "links" => ReachKind::Links,
            "prompt" => ReachKind::Prompt,
            "open" => ReachKind::Open,
            "page" => ReachKind::Page,
            "press" => ReachKind::Press,
            _ => ReachKind::Other,
        };
        let code = string(v, "code").map(|c| match kind {
            ReachKind::Prompt => message(&c),
            _ => exact(&c),
        });
        let text = words(v, "text").unwrap_or_default();
        // Nothing to show is still something it can reach: say so, from its
        // key, rather than leave it off the list you approve.
        let key = string(v, "key").unwrap_or_default();
        let text = match (&code, text.is_empty(), key.is_empty()) {
            (_, false, _) => text,
            (Some(_), true, _) => "Use".to_owned(),
            (None, true, false) => exact(&key),
            (None, true, true) => return None,
        };
        Some(Self {
            key,
            kind,
            text,
            code,
        })
    }

    fn decode_list(v: &Value, key: &str) -> Vec<Self> {
        list(v, key).filter_map(Self::decode).collect()
    }

    fn shown(&self, new: bool) -> Line {
        Line {
            new,
            text: self.text.clone(),
            code: self.code.clone(),
            block: self.kind == ReachKind::Prompt,
            side: matches!(self.kind, ReachKind::Run | ReachKind::Git)
                .then(|| "in projects it's on for".to_owned()),
            ..Line::default()
        }
    }
}

/// A button or panel it adds.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Adds {
    pub kind: AddsKind,
    pub title: String,
    pub detail: String,
    /// Why this one does nothing here.
    pub off: Option<String>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum AddsKind {
    Button,
    Panel,
    Other,
}

impl Adds {
    fn decode(v: &Value) -> Option<Self> {
        let kind = match v["kind"].as_str() {
            Some("button") => AddsKind::Button,
            Some("panel") => AddsKind::Panel,
            _ => AddsKind::Other,
        };
        Some(Self {
            kind,
            title: words(v, "title").or_else(|| words(v, "id"))?,
            detail: string(v, "detail")
                .map(|d| exact(d.trim()))
                .unwrap_or_default(),
            off: words(v, "off"),
        })
    }

    fn decode_list(v: &Value) -> Vec<Self> {
        list(v, "adds").filter_map(Self::decode).collect()
    }

    fn shown(&self) -> Line {
        Line {
            text: match self.kind {
                AddsKind::Button => "A button,",
                AddsKind::Panel => "A side panel,",
                AddsKind::Other => "Something this Threadbear doesn't know,",
            }
            .to_owned(),
            strong: Some(self.title.clone()),
            side: (!self.detail.is_empty()).then(|| self.detail.clone()),
            note: self.off.as_ref().map(|why| format!("Off. {why}")),
            ..Line::default()
        }
    }
}

/// A version of a plugin's folder, by its digest.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionRef {
    pub digest: String,
    pub version: Option<String>,
}

impl VersionRef {
    fn decode(v: &Value) -> Option<Self> {
        Some(Self {
            digest: string(v, "digest")?,
            version: words(v, "version"),
        })
    }
}

/// How a version came to run.
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum How {
    You,
    Itself,
    Back,
    Unknown,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Version {
    pub digest: String,
    pub version: Option<String>,
    pub at: i64,
    pub how: How,
    pub running: bool,
    /// It can't be gone back to.
    pub gone: bool,
}

impl Version {
    fn decode(v: &Value) -> Option<Self> {
        let named = VersionRef::decode(v)?;
        Some(Self {
            digest: named.digest,
            version: named.version,
            at: millis(&v["at"]),
            how: match v["how"].as_str() {
                Some("you") => How::You,
                Some("itself") => How::Itself,
                Some("back") => How::Back,
                _ => How::Unknown,
            },
            running: v["running"] == true,
            gone: v["gone"] == true,
        })
    }
}

/// A plugin you've added.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Installed {
    pub id: String,
    /// Raw, to open.
    pub dir: String,
    /// Its title, or its name (an id) without one.
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub enabled: bool,
    pub valid: bool,
    pub trust: TrustState,
    pub digest: Option<String>,
    pub access: Access,
    pub full_why: Vec<String>,
    pub commands: Vec<String>,
    pub skills: Vec<(String, String)>,
    pub errors: Vec<String>,
    /// It has our section: it adds things you see, in the projects it's on for.
    pub has_ui: bool,
    pub adds: Vec<Adds>,
    pub ui_problem: Option<String>,
    pub reach: Vec<Reach>,
    pub more: Vec<Reach>,
    pub needs_project: bool,
    /// Raw main checkouts, to send back.
    pub projects: Vec<String>,
    pub everywhere: bool,
    pub running: Option<VersionRef>,
    pub waiting: Option<VersionRef>,
    pub held: Option<VersionRef>,
    pub versions: Vec<Version>,
    pub read_problem: Option<String>,
}

impl Installed {
    pub fn decode(v: &Value) -> Option<Self> {
        let base = PluginEntry::decode(v)?;
        // Without our section there's no `access`: a skill or a server is
        // Full access all the same.
        let access = Access::decode(&v["access"]).unwrap_or(
            if base.skills.is_empty() && base.mcp_servers.is_empty() && base.mcp_commands.is_empty()
            {
                Access::Limited
            } else {
                Access::Full
            },
        );
        let adds = Adds::decode_list(v);
        let reach = Reach::decode_list(v, "reach");
        let ui_problem = words(v, "uiProblem");
        let shown = |s: &Vec<String>| s.iter().map(|s| line(s)).collect();
        Some(Self {
            name: words(v, "title").unwrap_or_else(|| line(&base.name)),
            version: base.version.as_deref().map(line),
            description: base.description.as_deref().map(line),
            enabled: base.enabled,
            valid: base.valid,
            trust: base.trust_state,
            digest: base.digest,
            access,
            full_why: strings(v, "fullWhy").iter().map(|s| line(s)).collect(),
            commands: base.mcp_commands.iter().map(|c| exact(c)).collect(),
            skills: base
                .skills
                .iter()
                .map(|s| (line(&s.name), line(&s.description)))
                .collect(),
            errors: shown(&base.errors),
            has_ui: v["access"].is_string()
                || !adds.is_empty()
                || !reach.is_empty()
                || ui_problem.is_some(),
            adds,
            ui_problem,
            reach,
            more: Reach::decode_list(v, "more"),
            needs_project: v["needsProject"] == true,
            projects: strings(v, "projects"),
            everywhere: v["everywhere"] == true,
            running: VersionRef::decode(&v["running"]),
            waiting: VersionRef::decode(&v["waiting"]),
            held: VersionRef::decode(&v["held"]),
            versions: list(v, "versions").filter_map(Version::decode).collect(),
            read_problem: words(v, "readProblem"),
            id: base.id,
            dir: base.dir,
        })
    }

    pub fn full(&self) -> bool {
        self.access == Access::Full
    }

    /// Added, but never allowed: turning it on is the first time you've seen
    /// what it can reach.
    pub fn first_time(&self) -> bool {
        self.running.is_none()
            && self.versions.is_empty()
            && (self.trust == TrustState::Untrusted
                || (self.trust == TrustState::NotNeeded && self.waiting.is_some()))
    }

    /// It wants to reach more than you allowed: the only thing that lights
    /// the left bar's dot.
    pub fn needs_you(&self) -> bool {
        self.waiting.is_some() && !self.first_time()
    }

    /// Something in it waits for your click before it runs.
    fn asks(&self) -> bool {
        self.first_time() || self.needs_you() || self.trust.needs_trust()
    }

    pub fn group(&self) -> Group {
        if self.needs_you() {
            Group::NeedsYou
        } else if self.enabled && self.valid && !self.asks() {
            Group::On
        } else {
            Group::Off
        }
    }

    /// The digest its Turn on, Trust or Allow and update would allow: the one
    /// whose words are on screen.
    fn offered(&self) -> Option<&str> {
        self.waiting
            .as_ref()
            .map(|w| w.digest.as_str())
            .or(self.digest.as_deref())
    }

    /// It wants your OK, with nothing it adds on yet: trusted for its skills
    /// before Threadbear knew what else was in it.
    fn unseen(&self) -> bool {
        self.needs_you() && self.running.is_none()
    }

    /// Whether allowing it needs a word on where it's on.
    fn asks_where(&self) -> bool {
        let nowhere = self.projects.is_empty() && (self.needs_project || !self.everywhere);
        self.has_ui && (self.first_time() || nowhere)
    }

    /// The version it's on, as the row and the page say it.
    fn version_now(&self) -> Option<&str> {
        self.running
            .as_ref()
            .map_or(self.version.as_deref(), |r| r.version.as_deref())
    }

    fn running_digest(&self) -> Option<&str> {
        self.versions
            .iter()
            .find(|v| v.running)
            .map(|v| v.digest.as_str())
            .or(self.running.as_ref().map(|r| r.digest.as_str()))
    }

    /// Beside its name on its row: "1.3.0 → 1.4.0 · Full access".
    pub fn row_meta(&self) -> String {
        let now = self.version_now();
        let to = self.waiting.as_ref().filter(|_| self.needs_you());
        let version = match (now, to.and_then(|w| w.version.as_deref())) {
            (Some(a), Some(b)) if a != b => Some(format!("{a} \u{2192} {b}")),
            (a, b) => a.or(b).map(str::to_owned),
        };
        row_meta(version, self.access)
    }

    /// The row's second line.
    pub fn row_line<Tz: TimeZone>(&self, now: &DateTime<Tz>) -> String {
        if self.needs_you() {
            return if self.unseen() {
                "Wants to add to your threads"
            } else if self.full() {
                "Changed, and waits for your OK"
            } else {
                "Wants to reach something new"
            }
            .to_owned();
        }
        if !self.valid {
            return "Threadbear can't read it".to_owned();
        }
        if self.first_time() || self.trust == TrustState::Untrusted {
            return "Not turned on yet".to_owned();
        }
        if self.trust == TrustState::Changed {
            return "Changed since you trusted it, so it's stopped".to_owned();
        }
        if !self.enabled {
            return "Turned off".to_owned();
        }
        if self.ui_problem.is_some() {
            return "What it adds isn't working".to_owned();
        }
        if self.has_ui && !self.everywhere && self.projects.is_empty() {
            return "Not on for any project".to_owned();
        }
        if self.read_problem.is_some() {
            return "Its last read didn't work".to_owned();
        }
        if self.held.is_some() {
            return "You went back to this one".to_owned();
        }
        let latest = self.versions.first();
        match latest
            .filter(|v| v.how == How::Itself && now.timestamp_millis() - v.at < 7 * 86_400_000)
        {
            Some(v) => format!("Updated {}", on_day(v.at, now)),
            None => "Up to date".to_owned(),
        }
    }
}

/// A plugin one of your repos suggests.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Suggested {
    /// Raw, to send back.
    pub repo: String,
    pub repo_name: String,
    pub path: String,
    /// Raw, to send back.
    pub dir: String,
    pub why: Option<String>,
    /// Its title, or its name (an id) without one.
    pub name: String,
    pub version: Option<String>,
    pub description: Option<String>,
    pub access: Access,
    pub full_why: Vec<String>,
    pub commands: Vec<String>,
    pub skills: Vec<(String, String)>,
    pub adds: Vec<Adds>,
    pub reach: Vec<Reach>,
    pub digest: Option<String>,
    pub problem: Option<String>,
}

impl Suggested {
    pub fn decode(v: &Value) -> Option<Self> {
        let (repo, dir) = (string(v, "repo")?, string(v, "dir")?);
        Some(Self {
            repo_name: words(v, "repoName").unwrap_or_else(|| line(&folder_name(&repo))),
            path: string(v, "path")
                .map(|p| exact(p.trim_start_matches("./")))
                .unwrap_or_default(),
            why: words(v, "why"),
            name: words(v, "title")
                .or_else(|| words(v, "name"))
                .unwrap_or_else(|| line(&folder_name(&dir))),
            version: words(v, "version"),
            description: words(v, "description"),
            // Unsaid is the most it could be, never the least.
            access: Access::decode(&v["access"]).unwrap_or(Access::Full),
            full_why: strings(v, "fullWhy").iter().map(|s| line(s)).collect(),
            commands: strings(v, "mcpCommands").iter().map(|c| exact(c)).collect(),
            skills: list(v, "skills")
                .filter_map(|s| {
                    let about = words(s, "description").unwrap_or_default();
                    Some((words(s, "name")?, about))
                })
                .collect(),
            adds: Adds::decode_list(v),
            reach: Reach::decode_list(v, "reach"),
            digest: string(v, "digest"),
            problem: words(v, "problem"),
            repo,
            dir,
        })
    }

    pub fn row_meta(&self) -> String {
        row_meta(self.version.clone(), self.access)
    }

    pub fn row_line(&self) -> String {
        match (&self.problem, &self.why, &self.description) {
            (Some(_), ..) => "It can't be added".to_owned(),
            (None, Some(words), _) | (None, None, Some(words)) => words.clone(),
            (None, None, None) => self.path.clone(),
        }
    }
}

fn row_meta(version: Option<String>, access: Access) -> String {
    let full = (access == Access::Full).then(|| "Full access".to_owned());
    let parts: Vec<String> = version.into_iter().chain(full).collect();
    parts.join(" \u{00B7} ")
}

/// `plugins.list`, whole.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Snapshot {
    /// The experiment is on, and the page exists. False from an older runner.
    pub ui: bool,
    pub installed: Vec<Installed>,
    pub suggested: Vec<Suggested>,
}

impl Snapshot {
    pub fn decode(v: &Value) -> Self {
        Self {
            ui: v["ui"] == true,
            installed: list(v, "plugins").filter_map(Installed::decode).collect(),
            suggested: list(v, "suggested").filter_map(Suggested::decode).collect(),
        }
    }

    /// How many want your OK to reach more: the left bar's dot.
    pub fn needs_you(&self) -> usize {
        self.installed.iter().filter(|p| p.needs_you()).count()
    }

    pub fn plugin(&self, id: &str) -> Option<&Installed> {
        self.installed.iter().find(|p| p.id == id)
    }

    pub fn suggestion(&self, dir: &str) -> Option<&Suggested> {
        self.suggested.iter().find(|s| s.dir == dir)
    }

    /// The Installed tab's groups that have something in them, in order.
    pub fn groups(&self) -> Vec<(Group, Vec<&Installed>)> {
        [Group::NeedsYou, Group::On, Group::Off]
            .into_iter()
            .map(|g| {
                let of = self.installed.iter().filter(|p| p.group() == g).collect();
                (g, of)
            })
            .filter(|(_, of): &(_, Vec<_>)| !of.is_empty())
            .collect()
    }

    /// The Suggested tab's: each repo with what it suggests, as they came.
    pub fn by_repo(&self) -> Vec<(&str, Vec<&Suggested>)> {
        let mut out: Vec<(&str, &str, Vec<&Suggested>)> = Vec::new();
        for s in &self.suggested {
            match out.iter_mut().find(|(repo, ..)| *repo == s.repo) {
                Some((.., of)) => of.push(s),
                None => out.push((&s.repo, &s.repo_name, vec![s])),
            }
        }
        out.into_iter().map(|(_, name, of)| (name, of)).collect()
    }
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Group {
    NeedsYou,
    On,
    Off,
}

impl Group {
    pub const fn label(self) -> &'static str {
        match self {
            Self::NeedsYou => "Needs you",
            Self::On => "On",
            Self::Off => "Off",
        }
    }
}

/// A row picked: a suggestion by its folder, an added one by its id.
#[derive(Clone, Debug, PartialEq, Eq, Hash)]
pub enum Pick {
    Suggested(String),
    Installed(String),
}

// ------------------------------------------------------- where it's on

/// Where you've said it should be on, before turning it on.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Place {
    pub everywhere: bool,
    /// Raw folders.
    pub projects: Vec<String>,
}

impl Place {
    /// How the choice starts: where it's on now, else everywhere if it can be
    /// and it's never been on. One you took off every project isn't put back.
    pub fn of(p: &Installed) -> Self {
        let fresh = p.projects.is_empty() && p.running.is_none();
        Self {
            everywhere: !p.needs_project && (p.everywhere || fresh),
            projects: p.projects.clone(),
        }
    }

    pub fn add(&mut self, folder: &str) {
        let folder = trimmed(folder);
        if !folder.is_empty() && !self.projects.iter().any(|p| p == folder) {
            self.projects.push(folder.to_owned());
        }
    }

    pub fn remove(&mut self, folder: &str) {
        self.projects.retain(|p| p != folder);
    }

    /// `plugins.setProjects` for it. Everywhere is never asked for a plugin
    /// that can't be.
    pub fn request(&self, p: &Installed) -> Value {
        json!({
            "id": p.id,
            "projects": self.projects,
            "everywhere": self.everywhere && !p.needs_project,
        })
    }
}

fn trimmed(folder: &str) -> &str {
    let cut = folder.trim_end_matches('/');
    if cut.is_empty() {
        folder
    } else {
        cut
    }
}

/// `plugins.trust` for what's on screen, or why it can't be sent yet. It
/// names the digest shown, so a folder changed since is refused, and leaves a
/// plugin you'd turned off as it was.
pub fn trust_request(p: &Installed, place: &Place) -> Result<Value, &'static str> {
    let digest = p.offered().ok_or(UNREAD)?;
    let mut params = json!({
        "id": p.id,
        "digest": digest,
        "enable": p.enabled || !p.needs_you(),
    });
    if p.asks_where() {
        if place.everywhere && !p.needs_project {
            params["everywhere"] = json!(true);
        } else {
            let first = place.projects.first().ok_or(PICK_A_PROJECT)?;
            params["folder"] = json!(first);
        }
    }
    Ok(params)
}

/// The projects to offer: `folders` in order, once each, without the home
/// folder itself or the ones it's on for.
pub fn offered_projects(
    folders: impl IntoIterator<Item = String>,
    home: &str,
    taken: &[String],
    most: usize,
) -> Vec<String> {
    let mut out: Vec<String> = Vec::new();
    for folder in folders {
        let folder = trimmed(&folder);
        if folder.is_empty()
            || folder == "/"
            || folder == trimmed(home)
            || taken.iter().any(|t| trimmed(t) == folder)
            || out.iter().any(|o| o == folder)
        {
            continue;
        }
        out.push(folder.to_owned());
        if out.len() == most {
            break;
        }
    }
    out
}

// ------------------------------------------------------------- the detail

/// One line of a section, drawn in this order: its words, a title in bold,
/// then code in the mono font, with a quiet note on the right and another
/// under it. Everything wraps.
#[derive(Clone, Debug, Default, PartialEq, Eq)]
pub struct Line {
    /// Green with a plus: it's what's new.
    pub new: bool,
    pub text: String,
    pub strong: Option<String>,
    pub code: Option<String>,
    /// The code gets a box of its own (a message, which can have lines).
    pub block: bool,
    pub side: Option<String>,
    pub note: Option<String>,
}

#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Section {
    pub title: &'static str,
    pub lines: Vec<Line>,
    /// Quiet sentences under it.
    pub notes: Vec<&'static str>,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Act {
    /// `plugins.addSuggested`.
    AddSuggested,
    /// `plugins.trust`.
    Trust,
}

/// The page's blue button.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct MainButton {
    pub act: Act,
    pub label: &'static str,
    pub tip: String,
    /// Why it can't be pressed yet.
    pub blocked: Option<&'static str>,
}

/// One line of Versions.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct VersionLine {
    pub digest: String,
    pub text: String,
    pub note: Option<&'static str>,
    pub when: String,
    /// Its button's words and tip, on one that can be gone back to.
    pub button: Option<(&'static str, String)>,
}

/// Where it's on, or where it will be.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Projects {
    pub title: &'static str,
    /// Nothing for a plugin that can't be on everywhere.
    pub everywhere: Option<bool>,
    /// Raw folders, as `Place` has them.
    pub folders: Vec<String>,
    pub note: Option<&'static str>,
}

/// The main panel for a row picked, as it's drawn.
#[derive(Clone, Debug, PartialEq, Eq)]
pub struct Detail {
    pub title: String,
    pub subtitle: String,
    /// Why the repo suggests it, or its own description: quoted, as neither
    /// is Threadbear's word.
    pub says: Option<String>,
    /// What's wrong, in orange.
    pub problems: Vec<String>,
    pub notes: Vec<String>,
    /// The Full access warning, with what makes it so.
    pub full: Option<Vec<String>>,
    pub sections: Vec<Section>,
    pub keeps_up: bool,
    /// The choice of projects, over the buttons while you're turning it on.
    pub choose: Option<Projects>,
    pub main: Option<MainButton>,
    /// "Stay on 1.3.0", beside Allow and update.
    pub stay: Option<String>,
    /// The switch at the top, for one that's been allowed.
    pub on: Option<bool>,
    pub projects: Option<Projects>,
    pub versions: Vec<VersionLine>,
    pub removable: bool,
}

fn quoted(who: &str, words: &str) -> String {
    format!("{who}: \u{201C}{words}\u{201D}")
}

fn version_words(version: Option<&str>) -> String {
    version.map_or_else(
        || "No version number".to_owned(),
        |v| format!("Version {v}"),
    )
}

/// "It can" and "It can't" for a Limited plugin.
fn reach_sections(reach: &[Reach]) -> Vec<Section> {
    let mut lines: Vec<Line> = reach.iter().map(|r| r.shown(false)).collect();
    if lines.is_empty() {
        lines.push(Line {
            text: "Only show what it adds".to_owned(),
            ..Line::default()
        });
    }
    let (cannot, notes) = cannot(reach);
    vec![
        Section {
            title: "It can",
            lines,
            notes: Vec::new(),
        },
        Section {
            title: "It can't",
            lines: vec![Line {
                text: cannot.to_owned(),
                side: Some("Threadbear stops it".to_owned()),
                ..Line::default()
            }],
            notes,
        },
    ]
}

/// What a Limited plugin can't do, given what it can, and what's worth
/// knowing about the rest. A command it runs can read files and go online
/// itself, so neither is ruled out for a plugin with one.
pub fn cannot(reach: &[Reach]) -> (&'static str, Vec<&'static str>) {
    let has = |kinds: &[ReachKind]| reach.iter().any(|r| kinds.contains(&r.kind));
    let mut notes = Vec::new();
    if has(&[ReachKind::Run, ReachKind::Press]) {
        notes.push("A command above does whatever it does when you run it yourself, which can include reading files and going online.");
    }
    if has(&[ReachKind::Prompt]) {
        notes.push("A message above goes to the thread's agent, which can do whatever you let it.");
    }
    if has(&[ReachKind::Page]) {
        notes.push("A page above is a website, and works like one.");
    }
    let words = if has(&[ReachKind::Other]) {
        "Reach anything that isn't listed above"
    } else if has(&[ReachKind::Run, ReachKind::Press]) {
        "Run anything else, or read your files or talk to anywhere by itself"
    } else if has(&[ReachKind::Page, ReachKind::Open, ReachKind::Links]) {
        "Read your files, run anything, or talk to anywhere else"
    } else {
        "Read your files, run anything, or talk to anywhere"
    };
    let words =
        if has(&[ReachKind::Git]) && !has(&[ReachKind::Other, ReachKind::Run, ReachKind::Press]) {
            // Its git questions name files, though never what's in them.
            "Read what's in your files, run anything, or talk to anywhere else"
        } else {
            words
        };
    (words, notes)
}

fn adds_section(adds: &[Adds]) -> Option<Section> {
    (!adds.is_empty()).then(|| Section {
        title: "It adds",
        lines: adds.iter().map(Adds::shown).collect(),
        notes: Vec::new(),
    })
}

/// All a Full access plugin starts and tells agents, whole: its servers, and
/// the commands its own buttons and panels run.
fn full_sections(
    commands: &[String],
    skills: &[(String, String)],
    reach: &[Reach],
) -> impl Iterator<Item = Section> {
    let servers = commands.iter().map(|c| Line {
        code: Some(c.clone()),
        ..Line::default()
    });
    let own = reach
        .iter()
        .filter(|r| matches!(r.kind, ReachKind::Run | ReachKind::Press))
        .map(|r| r.shown(false));
    let skills = skills.iter().map(|(name, about)| Line {
        strong: Some(name.clone()),
        note: (!about.is_empty()).then(|| about.clone()),
        ..Line::default()
    });
    [
        ("It runs", servers.chain(own).collect::<Vec<_>>()),
        ("Skills it gives your agents", skills.collect()),
    ]
    .into_iter()
    .filter(|(_, lines)| !lines.is_empty())
    .map(|(title, lines)| Section {
        title,
        lines,
        notes: Vec::new(),
    })
}

pub fn suggested_detail(s: &Suggested) -> Detail {
    let place = if s.path.is_empty() {
        format!("in the {} repo", s.repo_name)
    } else {
        format!("in the {} repo at {}", s.repo_name, s.path)
    };
    let full = s.access == Access::Full;
    let mut sections: Vec<Section> = adds_section(&s.adds).into_iter().collect();
    if !full && s.problem.is_none() {
        sections.extend(reach_sections(&s.reach));
    }
    if full {
        sections.extend(full_sections(&s.commands, &s.skills, &s.reach));
    }
    Detail {
        title: if full {
            format!("Add {}?", s.name)
        } else {
            format!("Turn on {}?", s.name)
        },
        subtitle: format!(
            "{}, {place}. Nobody has checked it.",
            version_words(s.version.as_deref())
        ),
        says: s
            .why
            .as_deref()
            .map(|w| quoted(&format!("Why {} suggests it", s.repo_name), w))
            .or_else(|| {
                s.description
                    .as_deref()
                    .map(|d| quoted("In its own words", d))
            }),
        problems: s
            .problem
            .iter()
            .map(|p| format!("It can't be added: {p}"))
            .collect(),
        notes: if full || s.problem.is_some() {
            Vec::new()
        } else {
            vec![format!(
                "It'll be on for {} only. You can add other projects after.",
                s.repo_name
            )]
        },
        full: full.then(|| s.full_why.clone()),
        sections,
        keeps_up: !full && s.problem.is_none(),
        choose: None,
        main: s.problem.is_none().then(|| MainButton {
            act: Act::AddSuggested,
            // Full access is only ever trusted on its own page.
            label: if full { "Add" } else { "Turn on" },
            tip: if full {
                format!("Add {}, turned off. You trust it on the next page", s.name)
            } else {
                format!("Turn on {} for {}", s.name, s.repo_name)
            },
            blocked: s.digest.is_none().then_some(UNREAD),
        }),
        stay: None,
        on: None,
        projects: None,
        versions: Vec::new(),
        removable: false,
    }
}

/// `place` is what you've picked so far, for one you're turning on.
/// `ask_where` shows the choice of projects whatever the runner said, once it
/// has refused for want of one.
pub fn installed_detail<Tz: TimeZone>(
    p: &Installed,
    place: &Place,
    ask_where: bool,
    home: &str,
    now: &DateTime<Tz>,
) -> Detail {
    let (first, update, full) = (p.first_time(), p.needs_you(), p.full());
    let from = shown_path(&p.dir, home);
    let changed = !first && !update && p.trust.needs_trust();
    let (title, subtitle) = if update {
        let to = p.waiting.as_ref().and_then(|w| w.version.as_deref());
        let have = p.version_now();
        let still = match have {
            // Its skills and servers are trusted already, and in use.
            _ if p.unseen() && full && p.enabled && !p.trust.needs_trust() => {
                "Its buttons and panels aren't on yet. Everything else in it works as before."
                    .to_owned()
            }
            _ if p.unseen() => "Its buttons and panels aren't on yet.".to_owned(),
            // Those stop as soon as its files change. What it adds to threads
            // stays at the version allowed.
            _ if full => "Its skills and servers are stopped until you trust it again. Its buttons and panels are still the ones you had.".to_owned(),
            Some(v) if Some(v) != to => format!("You still have {v}, and it works."),
            _ => "You still have the one you allowed, and it works.".to_owned(),
        };
        (
            if p.unseen() {
                format!("{} wants to add to your threads", p.name)
            } else if full {
                format!("{} has changed", p.name)
            } else if p.more.is_empty() {
                format!("{} has a new version", p.name)
            } else {
                format!("{} wants to reach more", p.name)
            },
            format!("{}. {still}", version_words(to)),
        )
    } else {
        let subtitle = format!("{}, from {from}", version_words(p.version_now()));
        if first && p.valid {
            (
                format!("Turn on {}?", p.name),
                format!("{subtitle}. Nobody has checked it."),
            )
        } else if changed {
            (format!("{} has changed", p.name), subtitle)
        } else {
            (p.name.clone(), subtitle)
        }
    };

    let mut problems: Vec<String> = Vec::new();
    if !p.valid {
        problems.push("Threadbear can't read this plugin.".to_owned());
    }
    problems.extend(p.errors.iter().cloned());
    if let Some(why) = &p.ui_problem {
        problems.push(format!("None of what it adds works: {why}"));
    }
    if let Some(why) = p.read_problem.as_ref().filter(|_| p.enabled && !first) {
        problems.push(format!("Its last read didn't work: {why}"));
    }
    if changed {
        problems.push(
            "Its files changed since you trusted it, so it's stopped until you trust it again."
                .to_owned(),
        );
    }
    let notes = p
        .held
        .iter()
        .map(|held| {
            let from = held.version.as_deref().unwrap_or("a newer version");
            format!(
                "You went back from {from}. It stays on this one until its folder changes again."
            )
        })
        .collect();

    let mut sections = Vec::new();
    if update && !full {
        if !p.more.is_empty() {
            sections.push(Section {
                title: "New",
                lines: p.more.iter().map(|r| r.shown(true)).collect(),
                notes: Vec::new(),
            });
        }
        let before: Vec<Line> = p
            .reach
            .iter()
            .filter(|r| !p.more.iter().any(|m| m.key == r.key))
            .map(|r| r.shown(false))
            .collect();
        if !before.is_empty() {
            sections.push(Section {
                title: "Same as before",
                lines: before,
                notes: Vec::new(),
            });
        }
    } else if p.valid {
        sections.extend(adds_section(&p.adds));
        if !full && p.ui_problem.is_none() {
            let mut can = reach_sections(&p.reach);
            if !first {
                can.truncate(1);
                can[0].title = "What it can reach";
            }
            sections.extend(can);
        }
    }

    if full {
        sections.extend(full_sections(&p.commands, &p.skills, &p.reach));
    }

    let asks = p.valid && p.asks() && (full || p.ui_problem.is_none());
    let choosing = asks && (p.asks_where() || (ask_where && p.has_ui));
    let blocked = trust_request(p, place).err();
    let main = asks.then(|| MainButton {
        act: Act::Trust,
        label: match (full, update) {
            (true, _) => "Trust",
            (false, true) if !p.unseen() => "Allow and update",
            (false, _) => "Turn on",
        },
        tip: blocked
            .map(str::to_owned)
            .unwrap_or_else(|| match (full, update) {
                _ if p.unseen() => format!("Let {} add this to your threads", p.name),
                (true, false) => format!("Trust {} and turn it on", p.name),
                (true, true) => format!("Trust {} as it is now", p.name),
                (false, true) => format!("Let {} reach what's new, and update it", p.name),
                (false, false) => format!("Turn on {}", p.name),
            }),
        blocked,
    });
    let allowed = p.valid && !first && !changed;
    // One stopped because its files changed can't be switched on: it's
    // trusted again, or removed.
    let switches = allowed
        && if full {
            !p.trust.needs_trust()
        } else {
            !p.unseen()
        };
    Detail {
        title,
        subtitle,
        says: p
            .description
            .as_deref()
            .filter(|_| !update)
            .map(|d| quoted("In its own words", d)),
        problems,
        notes,
        full: full.then(|| p.full_why.clone()),
        sections,
        keeps_up: first && !full && asks,
        choose: choosing.then(|| Projects {
            title: "Turn it on for",
            everywhere: (!p.needs_project).then_some(place.everywhere),
            folders: place.projects.clone(),
            note: (p.needs_project && place.projects.is_empty()).then_some(
                "It works in a project's folder, so pick at least one. It does nothing in the others.",
            ),
        }),
        main,
        stay: update.then(|| {
            let to = p.waiting.as_ref().and_then(|w| w.version.as_deref());
            match p.version_now() {
                _ if full || p.unseen() => "Not now".to_owned(),
                Some(v) if Some(v) != to => format!("Stay on {v}"),
                _ => "Keep the one I have".to_owned(),
            }
        }),
        on: switches.then_some(p.enabled),
        projects: (allowed && p.has_ui && !choosing && !p.unseen()).then(|| Projects {
            title: "On for",
            everywhere: (!p.needs_project).then_some(p.everywhere),
            folders: p.projects.clone(),
            note: (!p.everywhere && p.projects.is_empty())
                .then_some("No project yet, so you won't see it anywhere."),
        }),
        versions: version_lines(p, now),
        removable: true,
    }
}

fn version_lines<Tz: TimeZone>(p: &Installed, now: &DateTime<Tz>) -> Vec<VersionLine> {
    let running = p.running_digest();
    let held = p.held.as_ref().map(|h| h.digest.as_str());
    let oldest = p.versions.len().saturating_sub(1);
    let mut offered: Vec<&str> = Vec::new();
    p.versions
        .iter()
        .enumerate()
        .map(|(i, v)| {
            let label = v.version.as_deref().unwrap_or("No version number");
            let how = match v.how {
                // The runner keeps ten: past that, the oldest isn't the first.
                How::You if i == oldest && p.versions.len() < 10 => ", you turned it on",
                How::You => ", you allowed it",
                How::Itself => ", went in by itself",
                How::Back => ", you went back to it",
                How::Unknown => "",
            };
            let on = running == Some(v.digest.as_str());
            // The same files can be on the list twice (gone back to).
            let again = offered.contains(&v.digest.as_str());
            let button = (!on && !v.gone && !again).then(|| {
                offered.push(&v.digest);
                if held == Some(v.digest.as_str()) {
                    ("Use again", format!("Use {label} again"))
                } else {
                    ("Go back", format!("Go back to {label}"))
                }
            });
            VersionLine {
                digest: v.digest.clone(),
                text: format!("{label}{how}"),
                note: if on {
                    Some("the one you have")
                } else if v.gone && !again {
                    Some("not kept, so you can't go back to it")
                } else if v.how == How::Itself && !p.full() {
                    Some("reached nothing new")
                } else {
                    None
                },
                when: day(v.at, now),
                button,
            }
        })
        .collect()
}

// --------------------------------------------------------------- the days

const MONTHS: [&str; 12] = [
    "January",
    "February",
    "March",
    "April",
    "May",
    "June",
    "July",
    "August",
    "September",
    "October",
    "November",
    "December",
];
const WEEKDAYS: [&str; 7] = [
    "Monday",
    "Tuesday",
    "Wednesday",
    "Thursday",
    "Friday",
    "Saturday",
    "Sunday",
];

/// "Today", "Sunday", "9 December": nothing for a time the runner didn't say.
pub fn day<Tz: TimeZone>(at_ms: i64, now: &DateTime<Tz>) -> String {
    if at_ms <= 0 {
        return String::new();
    }
    let Some(at) = now.timezone().timestamp_millis_opt(at_ms).earliest() else {
        return String::new();
    };
    let ago = now
        .date_naive()
        .signed_duration_since(at.date_naive())
        .num_days();
    match ago {
        0 => "Today".to_owned(),
        1 => "Yesterday".to_owned(),
        2..=6 => WEEKDAYS[at.weekday().num_days_from_monday() as usize].to_owned(),
        _ => {
            let month = MONTHS[at.month0() as usize];
            if at.year() == now.year() {
                format!("{} {month}", at.day())
            } else {
                format!("{} {month} {}", at.day(), at.year())
            }
        }
    }
}

fn on_day<Tz: TimeZone>(at_ms: i64, now: &DateTime<Tz>) -> String {
    match day(at_ms, now) {
        d if d == "Today" || d == "Yesterday" => d.to_lowercase(),
        d => format!("on {d}"),
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use chrono::Utc;

    /// Tuesday 22 December 2026, noon.
    fn now() -> DateTime<Utc> {
        Utc.with_ymd_and_hms(2026, 12, 22, 12, 0, 0).unwrap()
    }
    fn days_ago(n: i64) -> i64 {
        now().timestamp_millis() - n * 86_400_000
    }
    fn reach(kind: &str, text: &str, code: Option<&str>) -> Value {
        json!({ "key": format!("{kind}:{text}:{code:?}"), "kind": kind, "text": text, "code": code })
    }
    fn weather() -> Value {
        json!({
            "id": "weather", "dir": "/Users/alex/dev/weather", "name": "weather", "version": "2.0.2",
            "enabled": true, "valid": true, "trustState": "trusted", "digest": "d2", "access": "limited",
            "adds": [{ "id": "rain", "kind": "panel", "title": "Rain", "detail": "live rows" }],
            "reach": [reach("run", "Run, by itself,", Some("git log -1")), reach("thread", "See the thread's title", None)],
            "needsProject": true, "projects": ["/Users/alex/dev/walkies"],
            "running": { "digest": "d2", "version": "2.0.2", "at": days_ago(2) },
            "versions": [
                { "digest": "d2", "version": "2.0.2", "at": days_ago(2), "how": "itself", "running": true },
                { "digest": "d1", "version": "2.0.1", "at": days_ago(13), "how": "you" },
                { "digest": "d0", "version": "1.0.0", "at": days_ago(400), "how": "you", "gone": true }
            ]
        })
    }
    /// A copy with the fields in `over` put over it.
    fn with(mut base: Value, over: Value) -> Value {
        for (k, v) in over.as_object().unwrap() {
            base[k] = v.clone();
        }
        base
    }
    fn plugin(v: Value) -> Installed {
        Installed::decode(&v).unwrap()
    }
    fn wants_more() -> Value {
        with(
            weather(),
            json!({
                "id": "checks", "name": "rust-checks", "version": "1.4.0", "digest": "n4",
                "reach": [reach("run", "Run, by itself,", Some("cargo clippy")), reach("links", "Show links to", Some("api.example.com"))],
                "more": [reach("links", "Show links to", Some("api.example.com"))],
                "running": { "digest": "n3", "version": "1.3.0", "at": days_ago(9) },
                "waiting": { "digest": "n4", "version": "1.4.0" },
                "versions": [{ "digest": "n3", "version": "1.3.0", "at": days_ago(9), "how": "you", "running": true }]
            }),
        )
    }
    fn fresh(needs_project: bool) -> Value {
        json!({
            "id": "new", "dir": "/w/new", "name": "new", "version": "0.1.0", "enabled": false, "valid": true,
            "trustState": "untrusted", "digest": "f1", "access": "limited", "needsProject": needs_project,
            "adds": [], "reach": [reach("git", "Read this project's git branches", None)], "projects": []
        })
    }
    fn detail(p: &Installed) -> Detail {
        installed_detail(p, &Place::of(p), false, "/Users/alex", &now())
    }

    #[test]
    fn an_older_runners_answer_has_no_page() {
        let snap = Snapshot::decode(&json!({ "enabled": true, "plugins": [weather()] }));
        assert!(!snap.ui);
        assert_eq!(snap.installed.len(), 1);
        assert_eq!(Snapshot::decode(&Value::Null), Snapshot::default());
    }

    #[test]
    fn odd_and_missing_fields_never_break_the_page() {
        let snap = Snapshot::decode(&json!({
            "ui": true,
            "plugins": [
                {}, 7, { "id": "bare" },
                { "id": "odd", "access": "sometimes", "reach": "none", "adds": [{}, { "kind": "gadget", "title": "G" }],
                  "projects": [1, "/w/a"], "versions": [{ "at": "soon" }, { "digest": "x", "how": "magic", "at": 1.5 }],
                  "waiting": {}, "running": 3, "needsProject": "yes", "new": { "field": true } }
            ],
            "suggested": [{ "name": "no folder" }, { "repo": "/w/walkies", "dir": "/w/walkies/tools/p" }]
        }));
        assert!(snap.ui);
        let ids: Vec<&str> = snap.installed.iter().map(|p| p.id.as_str()).collect();
        assert_eq!(ids, ["bare", "odd"]);
        let odd = snap.plugin("odd").unwrap();
        assert!(
            odd.full(),
            "an access it doesn't know is the most it could be"
        );
        assert_eq!(odd.adds[0].kind, AddsKind::Other);
        assert_eq!(odd.projects, ["/w/a"]);
        assert_eq!(odd.versions[0].how, How::Unknown);
        assert!(odd.waiting.is_none() && !odd.needs_project);
        let s = &snap.suggested[0];
        assert_eq!((s.name.as_str(), s.repo_name.as_str()), ("p", "walkies"));
        assert_eq!(s.access, Access::Full);
        for p in &snap.installed {
            detail(p);
        }
        suggested_detail(s);
    }

    #[test]
    fn only_one_that_wants_more_needs_you() {
        let snap = Snapshot::decode(&json!({
            "ui": true,
            "plugins": [
                with(weather(), json!({ "id": "off", "enabled": false })),
                weather(),
                with(fresh(true), json!({ "waiting": { "digest": "f1" } })),
                wants_more()
            ],
            "suggested": [{ "repo": "/w/a", "dir": "/w/a/p", "digest": "s" }]
        }));
        assert_eq!(snap.needs_you(), 1);
        let groups: Vec<(&str, Vec<&str>)> = snap
            .groups()
            .iter()
            .map(|(g, of)| (g.label(), of.iter().map(|p| p.id.as_str()).collect()))
            .collect();
        assert_eq!(
            groups,
            [
                ("Needs you", vec!["checks"]),
                ("On", vec!["weather"]),
                ("Off", vec!["off", "new"])
            ]
        );
    }

    #[test]
    fn suggestions_are_grouped_by_the_repo_that_makes_them() {
        let s = |repo: &str, dir: &str| json!({ "repo": repo, "dir": dir, "name": dir });
        let snap = Snapshot::decode(
            &json!({ "ui": true, "suggested": [s("/w/a", "1"), s("/w/b", "2"), s("/w/a", "3")] }),
        );
        let groups: Vec<(&str, usize)> = snap
            .by_repo()
            .iter()
            .map(|(name, of)| (*name, of.len()))
            .collect();
        assert_eq!(groups, [("a", 2), ("b", 1)]);
    }

    #[test]
    fn a_rows_line_says_how_it_is() {
        let says = |over: Value| plugin(with(weather(), over)).row_line(&now());
        assert_eq!(says(json!({})), "Updated on Sunday");
        assert_eq!(says(json!({ "versions": [] })), "Up to date");
        assert_eq!(says(json!({ "enabled": false })), "Turned off");
        assert_eq!(says(json!({ "projects": [] })), "Not on for any project");
        assert_eq!(
            says(json!({ "readProblem": "x" })),
            "Its last read didn't work"
        );
        assert_eq!(says(json!({ "valid": false })), "Threadbear can't read it");
        assert_eq!(
            plugin(wants_more()).row_line(&now()),
            "Wants to reach something new"
        );
        assert_eq!(plugin(fresh(true)).row_line(&now()), "Not turned on yet");
    }

    #[test]
    fn a_rows_version_says_what_it_would_become() {
        assert_eq!(plugin(weather()).row_meta(), "2.0.2");
        assert_eq!(plugin(wants_more()).row_meta(), "1.3.0 \u{2192} 1.4.0");
        let full = plugin(with(weather(), json!({ "access": "full" })));
        assert_eq!(full.row_meta(), "2.0.2 \u{00B7} Full access");
    }

    #[test]
    fn hidden_characters_are_spelled_out_and_nothing_is_cut() {
        let long = format!("npm run x {}", "y".repeat(4000));
        let p = plugin(with(
            weather(),
            json!({
                "name": "we\u{202E}ather\n  two",
                "reach": [reach("run", "Run,", Some("rm\u{200B} -rf  a\nb")), reach("run", "Run,", Some(&long)),
                          reach("prompt", "Send:", Some("one\ntwo\u{202E}"))],
                "mcpCommands": ["node\u{0007} x"], "skills": [{ "name": "s\u{2066}", "description": "**bold**" }]
            }),
        ));
        assert_eq!(p.name, "we[U+202E]ather two");
        assert_eq!(
            p.reach[0].code.as_deref(),
            Some("rm[U+200B] -rf  a[U+000A]b")
        );
        assert_eq!(p.reach[1].code.as_deref(), Some(long.as_str()));
        // Only a message has lines of its own, in a box that shows where it ends.
        assert_eq!(p.reach[2].code.as_deref(), Some("one\ntwo[U+202E]"));
        assert!(p.reach[2].shown(false).block);
        assert_eq!(p.commands, ["node[U+0007] x"]);
        assert_eq!(p.skills[0].0, "s[U+2066]");
        assert_eq!(p.skills[0].1, "**bold**");
    }

    #[test]
    fn a_reach_with_no_words_is_still_on_the_list() {
        let p = plugin(with(
            weather(),
            json!({ "reach": [{ "key": "camera:true", "kind": "camera" }, { "kind": "run", "code": "ls" }] }),
        ));
        assert_eq!(p.reach[0].text, "camera:true");
        assert_eq!(p.reach[0].kind, ReachKind::Other);
        assert_eq!(
            (p.reach[1].text.as_str(), p.reach[1].code.as_deref()),
            ("Use", Some("ls"))
        );
    }

    #[test]
    fn it_cant_only_promises_whats_true() {
        let of = |kinds: &[&str]| {
            let reach: Vec<Reach> = kinds
                .iter()
                .map(|k| Reach::decode(&reach(k, "x", None)).unwrap())
                .collect();
            let (words, notes) = cannot(&reach);
            (words, notes.len())
        };
        assert_eq!(
            of(&["thread"]).0,
            "Read your files, run anything, or talk to anywhere"
        );
        assert_eq!(
            of(&["links"]).0,
            "Read your files, run anything, or talk to anywhere else"
        );
        assert!(of(&["git"]).0.starts_with("Read what's in your files"));
        // A command reads files and goes online as it likes.
        for kind in ["run", "press"] {
            let (words, notes) = of(&[kind, "git"]);
            assert_eq!(
                words,
                "Run anything else, or read your files or talk to anywhere by itself"
            );
            assert_eq!(notes, 1);
        }
        assert_eq!(of(&["prompt", "page"]).1, 2);
        assert_eq!(
            of(&["run", "camera"]).0,
            "Reach anything that isn't listed above"
        );
    }

    #[test]
    fn a_suggestion_says_where_its_from_and_what_it_reaches() {
        let snap = Snapshot::decode(&json!({ "ui": true, "suggested": [{
            "repo": "/w/walkies", "repoName": "Walkies", "path": "./tools/stats", "dir": "/w/walkies/tools/stats",
            "why": "Live numbers", "name": "walkies-stats", "version": "1.2.0", "access": "limited", "digest": "s1",
            "adds": [{ "id": "a", "kind": "button", "title": "Website", "detail": "opens walkies.example" },
                     { "id": "b", "kind": "other", "title": "Clock", "detail": "", "off": "Needs a newer Threadbear." }],
            "reach": [reach("open", "Open, when you press Website,", Some("https://walkies.example"))]
        }] }));
        let d = suggested_detail(&snap.suggested[0]);
        assert_eq!(d.title, "Turn on walkies-stats?");
        assert_eq!(
            d.subtitle,
            "Version 1.2.0, in the Walkies repo at tools/stats. Nobody has checked it."
        );
        assert_eq!(
            d.says.as_deref(),
            Some("Why Walkies suggests it: \u{201C}Live numbers\u{201D}")
        );
        let titles: Vec<&str> = d.sections.iter().map(|s| s.title).collect();
        assert_eq!(titles, ["It adds", "It can", "It can't"]);
        assert_eq!(
            d.sections[0].lines[1].note.as_deref(),
            Some("Off. Needs a newer Threadbear.")
        );
        assert!(d.keeps_up && d.full.is_none());
        let main = d.main.unwrap();
        assert_eq!((main.label, main.blocked), ("Turn on", None));
    }

    #[test]
    fn a_suggestion_with_full_access_shows_no_list_to_rely_on() {
        let s = Suggested::decode(&json!({ "repo": "/w/a", "dir": "/w/a/p", "access": "full", "fullWhy": ["It has a skill"], "digest": "s", "reach": [reach("git", "x", None)] })).unwrap();
        let d = suggested_detail(&s);
        assert!(d.sections.is_empty() && !d.keeps_up && d.notes.is_empty());
        assert_eq!(d.full.unwrap(), ["It has a skill"]);
        // It's only added: trusting it is on its own page.
        assert_eq!(d.title, "Add p?");
        assert_eq!(d.main.unwrap().label, "Add");
        let whole = Suggested::decode(&json!({ "repo": "/w/a", "dir": "/w/a/p", "access": "full",
            "mcpCommands": ["tools: node ./server.mjs"], "skills": [{ "name": "Ship", "description": "How we ship" }, {}],
            "reach": [reach("press", "Run, when you press Go,", Some("npm run go"))] })).unwrap();
        let d = suggested_detail(&whole);
        assert_eq!(d.sections.len(), 2);
        let code: Vec<&str> = (d.sections[0].lines.iter())
            .filter_map(|l| l.code.as_deref())
            .collect();
        assert_eq!(code, ["tools: node ./server.mjs", "npm run go"]);
        assert_eq!(d.sections[1].lines.len(), 1);
        assert_eq!(d.sections[1].lines[0].strong.as_deref(), Some("Ship"));
        let broken = Suggested {
            problem: Some("no plugin.json".into()),
            ..s
        };
        let d = suggested_detail(&broken);
        assert!(d.main.is_none());
        assert_eq!(d.problems, ["It can't be added: no plugin.json"]);
    }

    #[test]
    fn one_that_works_in_a_projects_folder_waits_for_a_project() {
        let p = plugin(fresh(true));
        let mut place = Place::of(&p);
        assert!(!place.everywhere);
        assert_eq!(trust_request(&p, &place), Err(PICK_A_PROJECT));
        let d = detail(&p);
        assert_eq!(d.main.unwrap().blocked, Some(PICK_A_PROJECT));
        let choose = d.choose.unwrap();
        assert!(choose.everywhere.is_none() && choose.note.is_some());
        assert!(d.on.is_none() && d.projects.is_none());
        // Asking for everywhere anyway changes nothing.
        place.everywhere = true;
        assert_eq!(trust_request(&p, &place), Err(PICK_A_PROJECT));
        place.add("/w/walkies/");
        place.add("/w/walkies");
        assert_eq!(place.projects, ["/w/walkies"]);
        assert_eq!(
            trust_request(&p, &place).unwrap(),
            json!({ "id": "new", "digest": "f1", "enable": true, "folder": "/w/walkies" })
        );
    }

    #[test]
    fn one_that_doesnt_can_be_on_everywhere() {
        let p = plugin(fresh(false));
        let mut place = Place::of(&p);
        assert_eq!(trust_request(&p, &place).unwrap()["everywhere"], true);
        assert_eq!(detail(&p).choose.unwrap().everywhere, Some(true));
        place.everywhere = false;
        assert_eq!(trust_request(&p, &place), Err(PICK_A_PROJECT));
        assert_eq!(
            place.request(&p),
            json!({ "id": "new", "projects": [], "everywhere": false })
        );
        // Its files not read yet: nothing is allowed unseen.
        let unread = Installed { digest: None, ..p };
        assert!(trust_request(&unread, &Place::of(&unread)).is_err());
    }

    #[test]
    fn wanting_more_shows_whats_new_and_keeps_what_you_have() {
        let p = plugin(wants_more());
        let d = detail(&p);
        assert_eq!(d.title, "rust-checks wants to reach more");
        assert_eq!(
            d.subtitle,
            "Version 1.4.0. You still have 1.3.0, and it works."
        );
        assert_eq!(d.sections[0].title, "New");
        assert!(d.sections[0].lines[0].new);
        assert_eq!(
            d.sections[0].lines[0].code.as_deref(),
            Some("api.example.com")
        );
        assert_eq!(d.sections[1].title, "Same as before");
        assert_eq!(d.sections[1].lines.len(), 1);
        assert_eq!(d.main.as_ref().unwrap().label, "Allow and update");
        assert_eq!(d.stay.as_deref(), Some("Stay on 1.3.0"));
        assert_eq!(d.on, Some(true));
        // The one on screen, not the one it has; where it's on stays as it is.
        assert_eq!(
            trust_request(&p, &Place::of(&p)).unwrap(),
            json!({ "id": "checks", "digest": "n4", "enable": true })
        );
        // Turned off, it's updated and stays off.
        let off = Installed {
            enabled: false,
            ..p
        };
        assert_eq!(
            trust_request(&off, &Place::of(&off)).unwrap()["enable"],
            false
        );
    }

    #[test]
    fn an_update_that_now_needs_a_project_asks_for_one() {
        let p = plugin(with(
            wants_more(),
            json!({ "projects": [], "everywhere": true }),
        ));
        let d = detail(&p);
        assert!(d.choose.is_some() && d.projects.is_none());
        assert_eq!(d.main.unwrap().blocked, Some(PICK_A_PROJECT));
        // And one the runner refuses for want of a project shows the choice.
        let p = plugin(with(wants_more(), json!({ "needsProject": null })));
        assert!(detail(&p).choose.is_none());
        let asked = installed_detail(&p, &Place::of(&p), true, "", &now());
        assert!(asked.choose.is_some());
    }

    #[test]
    fn one_trusted_before_its_section_was_seen_wants_your_ok() {
        let p = plugin(with(
            wants_more(),
            json!({ "access": "full", "trustState": "trusted", "running": null, "versions": [], "projects": [],
                "mcpCommands": ["checks: node ./server.mjs"], "waiting": { "digest": "n4", "version": "1.4.0" } }),
        ));
        assert!(p.needs_you() && !p.first_time());
        assert_eq!(p.group(), Group::NeedsYou);
        assert_eq!(p.row_line(&now()), "Wants to add to your threads");
        assert_eq!(p.row_meta(), "1.4.0 \u{00B7} Full access");
        let d = detail(&p);
        assert_eq!(d.title, "rust-checks wants to add to your threads");
        assert_eq!(
            d.subtitle,
            "Version 1.4.0. Its buttons and panels aren't on yet. Everything else in it works as before."
        );
        assert_eq!(d.main.as_ref().unwrap().label, "Trust");
        assert_eq!(d.stay.as_deref(), Some("Not now"));
        // Its skills are in use, so it can still be switched off; where what
        // it adds goes is asked for first.
        assert_eq!(d.on, Some(true));
        assert!(d.choose.is_some() && d.projects.is_none());
        let mut place = Place::of(&p);
        assert_eq!(trust_request(&p, &place), Err(PICK_A_PROJECT));
        place.add("/w/walkies");
        assert_eq!(
            trust_request(&p, &place).unwrap(),
            json!({ "id": "checks", "digest": "n4", "enable": true, "folder": "/w/walkies" })
        );
    }

    #[test]
    fn a_changed_full_access_one_doesnt_claim_to_work() {
        let p = plugin(with(
            wants_more(),
            json!({ "access": "full", "trustState": "changed" }),
        ));
        assert_eq!(p.row_line(&now()), "Changed, and waits for your OK");
        let d = detail(&p);
        assert_eq!(
            d.subtitle,
            "Version 1.4.0. Its skills and servers are stopped until you trust it again. Its buttons and panels are still the ones you had."
        );
        assert!(d.on.is_none() && d.projects.is_some());
        assert_eq!(d.stay.as_deref(), Some("Not now"));
    }

    #[test]
    fn one_taken_off_every_project_isnt_put_everywhere_by_an_update() {
        let p = plugin(with(
            wants_more(),
            json!({ "needsProject": false, "projects": [] }),
        ));
        assert!(!Place::of(&p).everywhere);
        assert_eq!(trust_request(&p, &Place::of(&p)), Err(PICK_A_PROJECT));
        assert_eq!(detail(&p).choose.unwrap().everywhere, Some(false));
    }

    #[test]
    fn a_title_is_shown_and_the_id_only_without_one() {
        assert_eq!(plugin(weather()).name, "weather");
        let titled = |title: Value| plugin(with(weather(), json!({ "title": title })));
        assert_eq!(titled(json!("Suburb weather")).name, "Suburb weather");
        assert_eq!(
            detail(&titled(json!("Suburb weather"))).title,
            "Suburb weather"
        );
        // It's the plugin's own words, so an empty or odd one isn't used.
        for odd in [json!(""), json!("  "), json!(7), Value::Null] {
            assert_eq!(titled(odd).name, "weather");
        }
        assert!(!titled(json!("Rain\u{202E}y")).name.contains('\u{202E}'));

        let suggested = |v: Value| {
            let base = json!({ "repo": "/w/a", "dir": "/w/a/tools/stats", "access": "limited", "digest": "s" });
            Suggested::decode(&with(base, v)).unwrap()
        };
        let s = suggested(json!({ "name": "walkies-stats", "title": "Walkies stats" }));
        assert_eq!(s.name, "Walkies stats");
        assert_eq!(suggested_detail(&s).title, "Turn on Walkies stats?");
        assert_eq!(
            suggested(json!({ "name": "walkies-stats" })).name,
            "walkies-stats"
        );
        assert_eq!(suggested(json!({})).name, "stats");
    }

    #[test]
    fn versions_say_how_and_when_and_offer_going_back() {
        let p = plugin(weather());
        let lines = detail(&p).versions;
        assert_eq!(lines[0].text, "2.0.2, went in by itself");
        assert_eq!(lines[0].when, "Sunday");
        assert!(lines[0].button.is_none(), "it's the one you have");
        assert_eq!(lines[1].text, "2.0.1, you allowed it");
        assert_eq!(lines[1].when, "9 December");
        assert_eq!(
            lines[1].button,
            Some(("Go back", "Go back to 2.0.1".to_owned()))
        );
        assert_eq!(lines[2].text, "1.0.0, you turned it on");
        assert_eq!(lines[2].when, "17 November 2025");
        assert!(lines[2].button.is_none(), "it's gone");
    }

    #[test]
    fn gone_back_it_offers_the_newer_one_again_once() {
        let v = |digest: &str, version: &str, how: &str| json!({ "digest": digest, "version": version, "at": days_ago(1), "how": how });
        let p = plugin(with(
            weather(),
            json!({
                "running": { "digest": "d1", "version": "2.0.1", "at": days_ago(0) },
                "held": { "digest": "d2", "version": "2.0.2" },
                "versions": [with(v("d1", "2.0.1", "back"), json!({ "running": true })), v("d2", "2.0.2", "itself"), v("d1", "2.0.1", "you")]
            }),
        ));
        assert_eq!(p.group(), Group::On);
        assert_eq!(p.row_line(&now()), "You went back to this one");
        let d = detail(&p);
        assert_eq!(d.subtitle, "Version 2.0.1, from ~/dev/weather");
        assert_eq!(
            d.notes,
            ["You went back from 2.0.2. It stays on this one until its folder changes again."]
        );
        let buttons: Vec<Option<&str>> = d
            .versions
            .iter()
            .map(|v| v.button.as_ref().map(|b| b.0))
            .collect();
        assert_eq!(buttons, [None, Some("Use again"), None]);
    }

    #[test]
    fn full_access_shows_its_commands_and_no_list() {
        let p = plugin(json!({
            "id": "convex", "dir": "/w/convex", "name": "convex", "valid": true, "trustState": "untrusted", "digest": "c",
            "mcpCommands": ["convex: ./bin mcp start"], "skills": [{ "name": "auth", "description": "Add auth" }],
            "fullWhy": ["It runs a program"]
        }));
        assert!(p.full() && p.first_time() && !p.has_ui);
        let d = detail(&p);
        assert_eq!(d.main.as_ref().unwrap().label, "Trust");
        assert_eq!(d.full.as_deref().unwrap(), ["It runs a program"]);
        let titles: Vec<&str> = d.sections.iter().map(|s| s.title).collect();
        assert_eq!(titles, ["It runs", "Skills it gives your agents"]);
        assert_eq!(
            d.sections[0].lines[0].code.as_deref(),
            Some("convex: ./bin mcp start")
        );
        assert!(d.choose.is_none() && !d.keeps_up);
        // Nothing it adds is in a project, so none is sent.
        assert_eq!(
            trust_request(&p, &Place::of(&p)).unwrap(),
            json!({ "id": "convex", "digest": "c", "enable": true })
        );
        let changed = Installed {
            trust: TrustState::Changed,
            ..p
        };
        assert_eq!(changed.group(), Group::Off);
        assert!(!changed.needs_you() && !changed.first_time());
        let d = detail(&changed);
        assert_eq!(d.title, "convex has changed");
        assert!(d.main.is_some() && d.on.is_none() && d.problems[0].contains("stopped"));
    }

    #[test]
    fn whats_wrong_is_said_plainly() {
        let p = plugin(with(
            weather(),
            json!({ "readProblem": "It took over 25 seconds", "uiProblem": null }),
        ));
        assert_eq!(
            detail(&p).problems,
            ["Its last read didn't work: It took over 25 seconds"]
        );
        let p = plugin(with(
            fresh(true),
            json!({ "uiProblem": "It needs a newer Threadbear.", "reach": [] }),
        ));
        let d = detail(&p);
        assert_eq!(
            d.problems,
            ["None of what it adds works: It needs a newer Threadbear."]
        );
        assert!(d.main.is_none(), "turning it on would do nothing");
        let p = plugin(with(
            weather(),
            json!({ "valid": false, "errors": ["plugin.json isn't valid JSON"] }),
        ));
        let d = detail(&p);
        assert_eq!(d.problems.len(), 2);
        assert!(d.main.is_none() && d.on.is_none() && d.sections.is_empty() && d.removable);
    }

    #[test]
    fn projects_offered_are_once_each_and_never_home() {
        let of = ["/Users/alex", "/w/a", "/w/a/", "", "/w/b", "/w/c", "/"].map(str::to_owned);
        assert_eq!(
            offered_projects(of, "/Users/alex/", &["/w/b".into()], 9),
            ["/w/a", "/w/c"]
        );
    }

    #[test]
    fn days_read_as_a_person_says_them() {
        assert_eq!(day(days_ago(0), &now()), "Today");
        assert_eq!(day(days_ago(1), &now()), "Yesterday");
        assert_eq!(day(days_ago(6), &now()), "Wednesday");
        assert_eq!(day(days_ago(7), &now()), "15 December");
        assert_eq!(day(0, &now()), "");
        assert_eq!(on_day(days_ago(1), &now()), "yesterday");
    }
}
