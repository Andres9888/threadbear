// The owner's personal cloud runner as the app shows it (docs/cloud-runner.md,
// docs/protocol/cloud-start.md): one entry in Runs on, there before it's been
// set up, a window that sets it up, a card on the composer of each thread
// waiting for it, and a section in Settings > Runners. What each says, and
// which buttons it has, is decided here from the thread's `cloudStart` and the
// last `cloudRunner.state`.
use serde::Deserialize;
use serde_json::Value;

/// What a new thread's `service` pick holds for Cloud: it's kept, defaulted to
/// and warmed for with this Mac's folder and logins, and asked for with
/// `cloud: true`.
pub const CLOUD: &str = "cloudRunner";

/// Its name, in Runs on and wherever a thread says where it runs.
pub const NAME: &str = "Cloud";

/// How big its machine is: what each is on Fly is in convex/cloudFly.ts.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Size {
    #[default]
    Small,
    Medium,
    Large,
}

impl Size {
    pub const ALL: [Size; 3] = [Size::Small, Size::Medium, Size::Large];

    /// As the runner and the backend say it.
    pub fn id(self) -> &'static str {
        match self {
            Size::Small => "small",
            Size::Medium => "medium",
            Size::Large => "large",
        }
    }

    pub fn from_id(id: &str) -> Option<Size> {
        Size::ALL.into_iter().find(|s| s.id() == id)
    }

    pub fn name(self) -> &'static str {
        match self {
            Size::Small => "Small",
            Size::Medium => "Medium",
            Size::Large => "Large",
        }
    }

    pub fn machine(self) -> &'static str {
        match self {
            Size::Small => "2 CPUs, 2 GB",
            Size::Medium => "4 CPUs, 4 GB",
            Size::Large => "8 CPUs, 8 GB",
        }
    }

    /// Fly's prices of 28 Dec 2026 (https://fly.io/pricing.md) in Tokyo, the
    /// dearest region it's keeping, so nobody's told less than they pay:
    /// US$13.39, 26.78 and 53.55 for 30 days in Virginia, times 1.308.
    pub fn rate(self) -> &'static str {
        match self {
            Size::Small => "about 2¢ an hour",
            Size::Medium => "about 5¢ an hour",
            Size::Large => "about 10¢ an hour",
        }
    }

    /// What it costs, in a sentence.
    pub fn cost(self) -> String {
        format!(
            "{}, {} while it's awake, and {DISK}.",
            self.name(),
            self.rate()
        )
    }
}

const DISK: &str = "US$1.50 a month for its disk";

/// `ThreadSummary.cloudStart`: the thread waits to start on Cloud, its message
/// in its queue.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CloudStart {
    /// setup, starting, github or failed. One this app doesn't know still
    /// says it's waiting, with the way out.
    #[serde(deserialize_with = "crate::wire::field")]
    pub step: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub message: Option<String>,
    #[serde(deserialize_with = "crate::wire::field")]
    pub repo: Option<String>,
}

/// What to type on GitHub's page to sign Cloud in. Only in Cloud's state,
/// which is the owner's: a thread's summary reaches agents too.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct GitHubCode {
    #[serde(deserialize_with = "crate::wire::field")]
    pub code: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub url: String,
}

/// `cloudRunner.state`.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct CloudState {
    pub fly: Fly,
    pub runner: Option<CloudRunner>,
    /// How big it is can be chosen: the runner and the backend both take a size.
    pub sizes: bool,
    /// The emails of this Mac's Claude logins that Cloud would get.
    pub logins: Vec<String>,
    /// Whether they go to it.
    pub sharing: bool,
    /// GitHub's code, once asked for: one for every waiting thread.
    pub github: Option<GitHubCode>,
}

#[derive(Clone, Debug, Default, PartialEq)]
pub enum Fly {
    #[default]
    Idle,
    SignIn {
        url: String,
    },
    Choose {
        email: String,
        orgs: Vec<Org>,
    },
    Failed {
        message: String,
    },
}

/// A Fly organization the signed-in account is in.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct Org {
    #[serde(deserialize_with = "crate::wire::field")]
    pub id: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub name: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub slug: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub can_pay: bool,
}

impl Org {
    /// With Fly's short name after it: an account can have two called Personal.
    pub fn label(&self) -> String {
        if self.slug.is_empty() || self.slug == self.name {
            self.name.clone()
        } else {
            format!("{} ({})", self.name, self.slug)
        }
    }
}

/// The machine, as the backend has it (convex/cloudHostMachine.ts).
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase", default)]
pub struct CloudRunner {
    #[serde(deserialize_with = "crate::wire::field")]
    pub runner_id: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub org: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub region: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub app: String,
    /// None: nothing has said. A runner from before there was a choice made a small one.
    #[serde(deserialize_with = "size")]
    pub size: Option<Size>,
    /// creating, booting, ready, removing or failed.
    #[serde(deserialize_with = "crate::wire::field")]
    pub state: String,
    #[serde(deserialize_with = "crate::wire::field")]
    pub error: Option<String>,
    /// Fly won't take its key any more: only the owner can delete its app.
    #[serde(deserialize_with = "crate::wire::field")]
    pub refused: bool,
}

fn size<'de, D: serde::Deserializer<'de>>(d: D) -> Result<Option<Size>, D::Error> {
    let said: Option<String> = crate::wire::field(d)?;
    Ok(said.as_deref().and_then(Size::from_id))
}

impl CloudRunner {
    pub fn being_made(&self) -> bool {
        matches!(self.state.as_str(), "creating" | "booting")
    }

    pub fn is_ready(&self) -> bool {
        self.state == "ready"
    }

    /// Its app on fly.io.
    pub fn app_url(&self) -> String {
        format!("https://fly.io/apps/{}", self.app)
    }
}

impl CloudState {
    /// None when it isn't a state at all.
    pub fn decode(v: &Value) -> Option<CloudState> {
        let fly = v.get("fly").filter(|f| f.is_object())?;
        let text = |key: &str| fly[key].as_str().unwrap_or("").to_owned();
        let fly = match fly["step"].as_str() {
            Some("signIn") => Fly::SignIn { url: text("url") },
            Some("choose") => Fly::Choose {
                email: text("email"),
                orgs: fly["orgs"]
                    .as_array()
                    .into_iter()
                    .flatten()
                    .filter_map(|o| crate::wire::read::<Org>(o.clone()))
                    .filter(|o| !o.id.is_empty())
                    .collect(),
            },
            Some("failed") => Fly::Failed {
                message: text("message"),
            },
            _ => Fly::Idle,
        };
        Some(CloudState {
            fly,
            runner: crate::wire::read::<CloudRunner>(v["runner"].clone())
                .filter(|r| !r.runner_id.is_empty())
                .map(|mut r| {
                    if v["runner"]["size"].is_null() {
                        r.size = Some(Size::Small);
                    }
                    r
                }),
            sizes: v["sizes"] == true,
            logins: v["logins"]
                .as_array()
                .into_iter()
                .flatten()
                .filter_map(|l| l.as_str().map(str::to_owned))
                .collect(),
            sharing: v["sharing"] == true,
            github: crate::wire::read::<GitHubCode>(v["github"].clone())
                .filter(|g| !g.code.is_empty()),
        })
    }

    pub fn is_ready(&self) -> bool {
        self.runner.as_ref().is_some_and(CloudRunner::is_ready)
    }

    pub fn being_made(&self) -> bool {
        self.runner.as_ref().is_some_and(CloudRunner::being_made)
    }

    /// What Runs on says after its name, until it can be used as it is.
    pub fn menu_note(&self) -> Option<&'static str> {
        match self.runner.as_ref().map(|r| r.state.as_str()) {
            Some("ready") => None,
            Some("creating" | "booting") => Some("Setting up…"),
            Some("removing") => Some("Deleting…"),
            _ => Some("Set up…"),
        }
    }
}

/// The line under the new-thread box with Cloud picked.
pub fn hint(folder: &str, state: Option<&CloudState>) -> String {
    if state.is_some_and(CloudState::being_made) {
        return "Creating Cloud. Your message goes when it's ready.".to_owned();
    }
    let after = match state.and_then(CloudState::menu_note) {
        None => "",
        Some(_) => " once it's set up",
    };
    format!("Starts in {folder} on Cloud{after}.")
}

/// The link after that line, to the setup window, until Cloud's ready.
pub fn hint_link(state: Option<&CloudState>) -> Option<&'static str> {
    let state = state?;
    state.menu_note()?;
    Some(if state.being_made() {
        "Show setup"
    } else {
        "Set up…"
    })
}

/// What the app knows of `cloudRunner.state`.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Answer {
    #[default]
    Asking,
    /// Refused: the experiment is off, or this isn't the main Mac. Why.
    Off(String),
    Known(CloudState),
}

impl Answer {
    pub fn state(&self) -> Option<&CloudState> {
        match self {
            Answer::Known(state) => Some(state),
            _ => None,
        }
    }
}

/// Where the setup is before the runner has anything to say: the pages up to
/// signing in to Fly, and the two that lead off Where it runs.
#[derive(Clone, Copy, Debug, Default, PartialEq, Eq)]
pub enum Page {
    #[default]
    What,
    Where,
    /// Asking for another provider, on GitHub.
    Request,
    /// Having an agent add one.
    Agent,
    Connect,
}

impl Page {
    fn at(self) -> usize {
        match self {
            Page::What => WHAT,
            Page::Where | Page::Request | Page::Agent => WHERE,
            Page::Connect => CONNECT,
        }
    }
}

/// What Mike has said on the card so far that the runner hasn't been told:
/// one for every waiting thread, as they set up the same Cloud.
#[derive(Clone, Debug, Default, PartialEq)]
pub struct Picks {
    pub page: Page,
    pub size: Size,
    /// The other provider they'd like, as typed.
    pub provider: String,
    /// The organization's row clicked. None is the first that can pay.
    pub org: Option<String>,
    /// Use <name> was clicked: the card is on to the logins.
    pub org_settled: bool,
    /// Fly wouldn't end the sign-in, so it's still in their Fly account.
    pub fly_signed_in: bool,
}

impl Picks {
    /// Back, on any page that isn't Fly's: that's `Press::Cancel`.
    pub fn go_back(&mut self) {
        if self.org_settled {
            self.org_settled = false;
            return;
        }
        self.page = match self.page {
            Page::What | Page::Where => Page::What,
            Page::Request | Page::Agent | Page::Connect => Page::Where,
        };
    }

    fn provider(&self) -> &str {
        match self.provider.trim() {
            "" => "another provider",
            name => name,
        }
    }

    /// The GitHub issue that asks for it: its title and its words.
    pub fn issue(&self) -> (String, String) {
        let name = self.provider();
        (
            format!("Let Cloud run on {name}"),
            format!("I'd like to run Threadbear's cloud runner on {name} instead of Fly."),
        )
    }

    /// The new thread that adds it.
    pub fn agent_brief(&self) -> String {
        format!(
            "Add {} as a place Cloud can run, next to Fly: signing in, then making, waking, sleeping and deleting the machine. Read docs/cloud-runner.md first, and tell me how you'd do it before you write any code.",
            self.provider()
        )
    }
}

/// What a button does. The app makes the call; none of these is one by itself
/// except as its line says.
#[derive(Clone, Debug, PartialEq)]
pub enum Press {
    /// Opens the setup window. No call.
    Show,
    /// Closes it. No call.
    Close,
    /// Closes it with Cloud picked for the new thread. No call.
    Start,
    /// `cloudRunner.connect`, then its page in the browser.
    Connect,
    /// The Fly page again.
    OpenPage(String),
    /// `cloudRunner.cancel`.
    Cancel,
    /// On to the logins with this organization. No call.
    UseOrg(String),
    /// Back a page. No call.
    Back,
    /// On to a page. No call.
    Go(Page),
    /// The issue asking for another provider, in the browser for them to post.
    OpenIssue,
    /// A new thread, not sent, that adds one.
    StartAgent,
    /// `cloudRunner.create`.
    Create {
        org: String,
        share: bool,
        size: Size,
    },
    /// `cloudRunner.remove`, asked about first.
    Remove(String),
    /// `cloudRunner.remove` with `gone`.
    Gone(String),
    /// `threads.cloudStart`: here, retry or github.
    Here,
    Retry,
    GitHub,
    /// Copies the code and opens GitHub's page.
    CopyCode {
        code: String,
        url: String,
    },
    /// A page of Fly's in the browser.
    Page(String),
}

#[derive(Clone, Debug, PartialEq)]
pub struct CardButton {
    pub label: String,
    pub tip: String,
    pub press: Press,
    pub primary: bool,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Mark {
    Cloud,
    Spinner,
    Trouble,
}

#[derive(Clone, Debug, PartialEq)]
pub struct OrgRow {
    pub id: String,
    pub label: String,
    /// Card on file, or No card yet.
    pub note: &'static str,
    pub can_pay: bool,
    pub picked: bool,
}

/// The card on a waiting thread's composer, and what a step of the setup
/// window says.
#[derive(Clone, Debug, PartialEq)]
pub struct Card {
    pub mark: Mark,
    pub title: String,
    pub text: String,
    pub orgs: Vec<OrgRow>,
    /// GitHub's one-time code, shown large.
    pub code: Option<String>,
    pub buttons: Vec<CardButton>,
}

fn button(label: impl Into<String>, tip: impl Into<String>, press: Press) -> CardButton {
    CardButton {
        label: label.into(),
        tip: tip.into(),
        press,
        primary: false,
    }
}

fn lead(label: impl Into<String>, tip: impl Into<String>, press: Press) -> CardButton {
    CardButton {
        primary: true,
        ..button(label, tip, press)
    }
}

fn here() -> CardButton {
    button(
        "Run on this Mac",
        "Start this thread on this Mac, and leave Cloud for later",
        Press::Here,
    )
}

fn card(mark: Mark, title: impl Into<String>, text: impl Into<String>) -> Card {
    Card {
        mark,
        title: title.into(),
        text: text.into(),
        orgs: Vec::new(),
        code: None,
        buttons: Vec::new(),
    }
}

impl Card {
    fn with(mut self, buttons: impl IntoIterator<Item = CardButton>) -> Card {
        self.buttons.extend(buttons);
        self
    }
}

/// The words that came with a failure, or plain ones when none did.
fn why(message: Option<&str>) -> String {
    message
        .map(str::trim)
        .filter(|m| !m.is_empty())
        .unwrap_or("It didn't say why.")
        .to_owned()
}

/// The names as a sentence lists them: a, b and c.
fn listed(names: &[String]) -> String {
    match names {
        [] => String::new(),
        [one] => one.clone(),
        [most @ .., last] => format!("{} and {last}", most.join(", ")),
    }
}

/// The setup window's steps, down its left side.
pub const STEPS: [&str; 6] = [
    "What it is",
    "Where it runs",
    "Connect Fly",
    "Who pays",
    "Claude logins",
    "Create",
];
const WHAT: usize = 0;
const WHERE: usize = 1;
const CONNECT: usize = 2;
const PAYS: usize = 3;
const LOGINS: usize = 4;
const CREATE: usize = 5;

/// A line of a step's body.
#[derive(Clone, Debug, PartialEq)]
pub enum Row {
    Fact(&'static str, String),
    Done(String),
    Now(String),
    Next(String),
}

/// What the setup window shows (cloud_setup.rs).
#[derive(Clone, Debug, PartialEq)]
pub struct Setup {
    /// The step it's at, in `STEPS`. Past the last, Cloud is ready.
    pub at: usize,
    pub card: Card,
    pub rows: Vec<Row>,
    pub body: Body,
    /// The quieter ways on, under the body.
    pub links: Vec<CardButton>,
}

/// What a step has besides its rows.
#[derive(Clone, Debug, Default, PartialEq)]
pub enum Body {
    #[default]
    Plain,
    /// This Mac beside Cloud.
    Compare,
    /// Fly, and the sizes with the one picked. None when there's no choice of size.
    Provider(Option<Size>),
    /// The provider's name to type, and what goes out with it.
    Ask(Vec<String>),
}

fn setup_at(at: usize, card: Card) -> Setup {
    Setup {
        at,
        card,
        rows: Vec::new(),
        body: Body::Plain,
        links: Vec::new(),
    }
}

/// `for_thread`: it was opened from a thread that's waiting, not from the
/// new-thread box.
pub fn setup(answer: &Answer, picks: &Picks, for_thread: bool) -> Setup {
    let step = setup_at;
    let state = match answer {
        Answer::Asking => {
            return step(
                picks.page.at(),
                card(Mark::Spinner, "Checking on Cloud", ""),
            )
        }
        Answer::Off(message) => {
            return step(
                picks.page.at(),
                card(
                    Mark::Trouble,
                    "Cloud can't be set up right now",
                    why(Some(message)),
                ),
            );
        }
        Answer::Known(state) => state,
    };
    if let Some(runner) = &state.runner {
        match runner.state.as_str() {
            "ready" => return ready_step(state, runner, for_thread),
            "creating" | "booting" => return making_step(runner, picks),
            // Once they've asked for another sign-in, it's about that.
            _ if state.fly == Fly::Idle => {
                let failed = runner.error.is_some() || runner.state == "failed";
                return step(if failed { CREATE } else { CONNECT }, trouble_card(runner));
            }
            _ => {}
        }
    }
    match &state.fly {
        Fly::Idle => intro(state, picks),
        Fly::SignIn { url } => step(
            CONNECT,
            card(
                Mark::Spinner,
                "Approve Threadbear in your browser",
                "Fly's page is open there. This carries on by itself once you've approved it.",
            )
            .with([
                button("Back", "Stop waiting for fly.io", Press::Cancel),
                button(
                    "Open the page again",
                    "Open fly.io's sign-in page again",
                    Press::OpenPage(url.clone()),
                ),
            ]),
        ),
        Fly::Failed { message } => step(
            CONNECT,
            card(Mark::Trouble, "Fly isn't connected", why(Some(message))).with([lead(
                "Try again",
                "Sign in to Fly again in your browser",
                Press::Connect,
            )]),
        ),
        Fly::Choose { email, orgs } => {
            let picked = orgs
                .iter()
                .filter(|o| o.can_pay)
                .find(|o| picks.org.as_deref() == Some(&o.id))
                .or_else(|| orgs.iter().find(|o| o.can_pay));
            match picked {
                Some(org) if picks.org_settled => step(LOGINS, logins_card(org, state, picks.size)),
                _ => step(PAYS, payer_card(email, orgs, picked)),
            }
        }
    }
}

/// The pages before Fly has been asked for anything.
fn intro(state: &CloudState, picks: &Picks) -> Setup {
    let back = |tip: &str| button("Back", tip, Press::Back);
    let fact = |name, text: &str| Row::Fact(name, text.to_owned());
    // What was picked when there was a choice counts for nothing without one.
    let size = if state.sizes { picks.size } else { Size::Small };
    let at = picks.page.at();
    match picks.page {
        Page::What => Setup {
            rows: vec![
                fact("Whose it is", "Yours. It's in your own account, and you pay the provider directly."),
                fact("When idle", "It goes to sleep. Your next message wakes it in about 15 seconds."),
                fact("Your code", "It gets its own copy of the repo, so push work you want it to see."),
            ],
            body: Body::Compare,
            ..setup_at(
                at,
                card(
                    Mark::Cloud,
                    "What's a cloud runner?",
                    "It's a computer on the internet that runs your threads, instead of this Mac.",
                )
                .with([lead(
                    "Choose where it runs",
                    "Go on to the provider and the machine's size",
                    Press::Go(Page::Where),
                )]),
            )
        },
        Page::Where => Setup {
            body: Body::Provider(state.sizes.then_some(size)),
            links: vec![
                button(
                    "Request a provider",
                    "Ask for another one on GitHub",
                    Press::Go(Page::Request),
                ),
                button(
                    "Have an agent add one",
                    "Start a thread that adds another one to your copy of Threadbear",
                    Press::Go(Page::Agent),
                ),
            ],
            ..setup_at(
                at,
                card(
                    Mark::Cloud,
                    "Where should it run?",
                    "Threadbear can only set up Fly for now.",
                )
                .with([
                    back("Go back to what it is"),
                    lead(
                        "Continue with Fly",
                        "Go on to connecting your Fly account",
                        Press::Go(Page::Connect),
                    ),
                ]),
            )
        },
        Page::Request => {
            let (title, words) = picks.issue();
            Setup {
                body: Body::Ask(vec![title, words]),
                ..setup_at(
                    at,
                    card(
                        Mark::Cloud,
                        "Request a provider",
                        "This opens a GitHub issue for you to check and post.",
                    )
                    .with([
                        back("Go back to where it runs"),
                        lead(
                            "Open on GitHub",
                            "Open the issue in your browser. Nothing is posted until you do it there",
                            Press::OpenIssue,
                        ),
                    ]),
                )
            }
        }
        Page::Agent => Setup {
            body: Body::Ask(vec![picks.agent_brief()]),
            ..setup_at(
                at,
                card(
                    Mark::Cloud,
                    "Have an agent add a provider",
                    "This opens a new thread in your copy of Threadbear. It's a proper coding job, so expect to review it and try it before you rely on it.",
                )
                .with([
                    back("Go back to where it runs"),
                    lead(
                        "Open the thread",
                        "Open a new thread with these words in it, for you to change and send",
                        Press::StartAgent,
                    ),
                ]),
            )
        },
        Page::Connect => Setup {
            rows: vec![
                Row::Fact("Machine", size.cost()),
                fact("Region", "The nearest to you."),
                fact("Undo it", "Delete Cloud any time in Settings > Runners."),
            ],
            ..setup_at(
                at,
                card(
                    Mark::Cloud,
                    "Connect your Fly account",
                    "Fly opens in your browser, to sign in or make an account. Threadbear makes one app there, and the key it keeps only works for that app.",
                )
                .with([
                    back("Go back to where it runs"),
                    lead(
                        "Connect Fly",
                        "Sign in to Fly, or make an account, in your browser",
                        Press::Connect,
                    ),
                ]),
            )
        },
    }
}

/// The card for a thread waiting on Cloud.
pub fn start_card(start: &CloudStart, answer: &Answer) -> Card {
    match start.step.as_str() {
        "setup" => held_card(answer),
        "starting" => starting(),
        "github" => github_card(start, answer.state().and_then(|s| s.github.as_ref())),
        "failed" => card(
            Mark::Trouble,
            "This didn't start on Cloud",
            why(start.message.as_deref()),
        )
        .with([
            lead("Try again", "Try starting it on Cloud again", Press::Retry),
            here(),
        ]),
        _ => card(
            Mark::Cloud,
            "Waiting for Cloud",
            start.message.clone().unwrap_or_default(),
        )
        .with([here()]),
    }
}

fn starting() -> Card {
    card(Mark::Spinner, "Starting on Cloud", "")
}

fn github_card(start: &CloudStart, code: Option<&GitHubCode>) -> Card {
    let repo = start
        .repo
        .as_deref()
        .filter(|r| !r.is_empty())
        .unwrap_or("your repo");
    let title = format!("Cloud needs GitHub to fetch {repo}");
    match code {
        Some(g) => Card {
            code: Some(g.code.clone()),
            ..card(
                Mark::Cloud,
                title,
                "Type this code on GitHub's page. The thread starts by itself once you've approved it.",
            )
        }
        .with([
            lead(
                "Copy code and open GitHub",
                "Copy the code and open GitHub's page for it in your browser",
                Press::CopyCode {
                    code: g.code.clone(),
                    url: g.url.clone(),
                },
            ),
            here(),
        ]),
        None => card(
            Mark::Cloud,
            title,
            // The last code ran out, say.
            start.message.clone().filter(|m| !m.is_empty()).unwrap_or_else(|| {
                "You sign in on github.com once. The sign-in is kept on Cloud's disk, for the agents there to fetch and push with.".to_owned()
            }),
        )
        .with([
            lead("Connect GitHub", "Get a code to sign Cloud in to GitHub with", Press::GitHub),
            here(),
        ]),
    }
}

/// A thread waiting for Cloud to be set up: one line, with the way to the
/// window that does it.
fn held_card(answer: &Answer) -> Card {
    let state = match answer {
        Answer::Asking => return card(Mark::Spinner, "Checking on Cloud", "").with([here()]),
        Answer::Off(message) => {
            return card(
                Mark::Trouble,
                "Cloud can't be set up right now",
                why(Some(message)),
            )
            .with([here()]);
        }
        Answer::Known(state) => state,
    };
    if state.is_ready() {
        return starting();
    }
    if state.being_made() {
        return card(
            Mark::Spinner,
            "Creating Cloud",
            "Your message goes when it's ready.",
        )
        .with([
            button("Show setup", "See how making Cloud is going", Press::Show),
            here(),
        ]);
    }
    let finish = lead(
        "Finish setup",
        "Set Cloud up, and this thread starts there by itself",
        Press::Show,
    );
    match &state.runner {
        Some(runner) if state.fly == Fly::Idle => {
            card(Mark::Trouble, trouble_card(runner).title, "").with([finish, here()])
        }
        _ => card(
            Mark::Cloud,
            "Cloud isn't set up yet",
            "Your message goes when it's ready.",
        )
        .with([finish, here()]),
    }
}

fn payer_card(email: &str, orgs: &[Org], picked: Option<&Org>) -> Card {
    let who = if email.is_empty() {
        "Signed in to Fly".to_owned()
    } else {
        format!("Signed in to Fly as {email}")
    };
    let back = button("Back", "Sign out of Fly again", Press::Cancel);
    let mut card = match picked {
        Some(org) => card(Mark::Cloud, "Who pays for Cloud?", who).with([
            back,
            lead(
                format!("Use {}", org.name),
                format!("{} pays Fly for Cloud", org.label()),
                Press::UseOrg(org.id.clone()),
            ),
        ]),
        // Nothing to pick: the way on is a card, on Fly's own page.
        None => {
            let slug = orgs.first().map_or("personal", |o| o.slug.as_str());
            card(
                Mark::Cloud,
                "Fly needs a card first",
                format!("{who}. Add a card on fly.io, then check again."),
            )
            .with([
                back,
                button(
                    "Check again",
                    "Sign in to Fly again to see the card",
                    Press::Connect,
                ),
                lead(
                    "Add a card on fly.io",
                    "Open Fly's billing page in your browser",
                    Press::Page(format!("https://fly.io/dashboard/{slug}/billing")),
                ),
            ])
        }
    };
    card.orgs = orgs
        .iter()
        .map(|o| OrgRow {
            id: o.id.clone(),
            label: o.label(),
            note: if o.can_pay {
                "Card on file"
            } else {
                "No card yet"
            },
            can_pay: o.can_pay,
            picked: picked.is_some_and(|p| p.id == o.id),
        })
        .collect();
    card
}

fn logins_card(org: &Org, state: &CloudState, size: Size) -> Card {
    let logins = &state.logins;
    let create = |share| Press::Create {
        org: org.id.clone(),
        share,
        size: if state.sizes { size } else { Size::Small },
    };
    let back = button("Back", "Choose who pays again", Press::Back);
    if logins.is_empty() {
        return card(
            Mark::Cloud,
            format!("Create Cloud on {}?", org.label()),
            "It has no Claude login yet. Add one for it in Settings > Runners once it's ready.",
        )
        .with([
            back,
            lead(
                "Create Cloud",
                format!(
                    "Make its machine and disk on Fly, paid for by {}",
                    org.label()
                ),
                create(false),
            ),
        ]);
    }
    card(
        Mark::Cloud,
        "Let Cloud use this Mac's Claude logins?",
        format!(
            "{}. Without them, add a login for it in Settings > Runners, where you can also change this later.",
            listed(logins)
        ),
    )
    .with([
        back,
        button(
            "Create without them",
            format!("Make Cloud on Fly, paid for by {}, with no Claude login yet", org.label()),
            create(false),
        ),
        lead(
            "Allow and create Cloud",
            format!("Make Cloud on Fly, paid for by {}, with these logins", org.label()),
            create(true),
        ),
    ])
}

fn making_step(runner: &CloudRunner, picks: &Picks) -> Setup {
    let machine = "Making its machine and disk on Fly".to_owned();
    let tools = "Installing Claude Code, Codex and GitHub's tools".to_owned();
    let mut text = "This takes about 2 minutes. You can close this and carry on, and a message you send goes when it's ready.".to_owned();
    if picks.fly_signed_in {
        text += " ";
        text += STILL_SIGNED_IN;
    }
    Setup {
        rows: if runner.state == "creating" {
            vec![Row::Now(machine), Row::Next(tools)]
        } else {
            vec![Row::Done(machine), Row::Now(tools)]
        },
        ..setup_at(
            CREATE,
            card(Mark::Spinner, "Creating Cloud", text).with([button(
                "Cancel and delete it",
                "Stop, and delete what's been made on Fly. It asks first",
                Press::Remove(runner.runner_id.clone()),
            )]),
        )
    }
}

fn ready_step(state: &CloudState, runner: &CloudRunner, for_thread: bool) -> Setup {
    let mut rows = Vec::new();
    if !runner.org.is_empty() {
        rows.push(Row::Done(format!("{} pays Fly for it", runner.org)));
    }
    rows.push(if state.sharing {
        Row::Done("It has this Mac's Claude logins".to_owned())
    } else {
        Row::Next("It has no Claude login yet. Add one in Settings > Runners".to_owned())
    });
    let (text, on) = if for_thread {
        (
            "Your thread is starting there now.",
            lead(
                "Done",
                "Close this, and go back to your thread",
                Press::Close,
            ),
        )
    } else {
        (
            "It sleeps when nothing is running, and your next message wakes it.",
            lead(
                "Start a thread on Cloud",
                "Close this with Cloud picked for your new thread",
                Press::Start,
            ),
        )
    };
    Setup {
        rows,
        ..setup_at(
            STEPS.len(),
            card(Mark::Cloud, "Cloud is ready", text).with([on]),
        )
    }
}

/// After `flySignedOut: false`.
pub const STILL_SIGNED_IN: &str =
    "Fly didn't end Threadbear's sign-in, so remove it under Access Tokens in your Fly account.";

/// It never came up, or is being deleted.
fn trouble_card(runner: &CloudRunner) -> Card {
    if runner.refused {
        return card(
            Mark::Trouble,
            "Fly won't let Threadbear delete the last Cloud",
            refused_words(runner),
        )
        .with([
            button(
                "I've deleted it",
                "Forget the old Cloud, so you can set up another",
                Press::Gone(runner.runner_id.clone()),
            ),
            lead(
                "Open fly.io",
                "Open its app on fly.io, to delete it there",
                Press::Page(runner.app_url()),
            ),
        ]);
    }
    let again = lead(
        "Try again",
        "Sign in to Fly again and make another",
        Press::Connect,
    );
    let title = match (runner.state.as_str(), &runner.error) {
        ("removing", None) => "Cloud is being deleted",
        _ => "Cloud couldn't be set up",
    };
    let text = match (runner.state.as_str(), &runner.error) {
        ("removing", None) => {
            "You can set up another once it's gone, in a minute or so.".to_owned()
        }
        ("removing", Some(e)) => format!(
            "{} What was made is being deleted, which takes a minute or so.",
            why(Some(e))
        ),
        (_, e) => format!("{} Nothing is left on Fly.", why(e.as_deref())),
    };
    card(Mark::Trouble, title, text).with([again])
}

/// What to do once Fly has turned its key down.
pub fn refused_words(runner: &CloudRunner) -> String {
    format!(
        "Fly doesn't take its key any more, so Threadbear can't delete it. Delete the app {} on fly.io: you pay for it until then.",
        runner.app
    )
}

/// The confirm before deleting it: its title, its words and its button.
pub fn delete_question(runner: Option<&CloudRunner>) -> (&'static str, &'static str, &'static str) {
    if runner.is_some_and(CloudRunner::being_made) {
        (
            "Stop and delete Cloud?",
            "This stops setting Cloud up and deletes what's been made on Fly. Threads waiting for it stay here with their messages.",
            "Stop and Delete",
        )
    } else {
        (
            "Delete Cloud?",
            "This deletes the machine and everything on its disk. Work there that hasn't been pushed is lost.",
            "Delete Cloud",
        )
    }
}

/// How it is, in Settings > Runners.
pub fn state_words(runner: &CloudRunner) -> String {
    match runner.state.as_str() {
        "creating" => "Being made on Fly".to_owned(),
        "booting" => "Starting for the first time".to_owned(),
        "ready" => "Ready".to_owned(),
        "removing" if runner.refused => refused_words(runner),
        "removing" => match &runner.error {
            Some(e) => format!("Being deleted. {e}"),
            None => "Being deleted".to_owned(),
        },
        "failed" => format!(
            "Couldn't be set up. {} Nothing is left on Fly.",
            why(runner.error.as_deref())
        ),
        _ => "On Fly".to_owned(),
    }
}

/// A Fly region's city, with Fly's own code for it.
pub fn region_name(code: &str) -> String {
    let city = match code {
        "ams" => "Amsterdam",
        "arn" => "Stockholm",
        "bom" => "Mumbai",
        "cdg" => "Paris",
        "dfw" => "Dallas",
        "ewr" => "New Jersey",
        "fra" => "Frankfurt",
        "gru" => "São Paulo",
        "iad" => "Virginia",
        "jnb" => "Johannesburg",
        "lax" => "Los Angeles",
        "lhr" => "London",
        "nrt" => "Tokyo",
        "ord" => "Chicago",
        "sin" => "Singapore",
        "sjc" => "San Jose",
        "syd" => "Sydney",
        "yyz" => "Toronto",
        _ => return code.to_owned(),
    };
    format!("{city} ({code})")
}

/// Whether a runner's id is a personal cloud runner's (`cloud-` and eight hex
/// digits, runner/src/cloud-runner.ts): how Settings can tell there's one when
/// the experiment is off and `cloudRunner.state` says nothing.
pub fn is_cloud_runner(id: &str) -> bool {
    id.strip_prefix("cloud-")
        .is_some_and(|rest| rest.len() == 8 && rest.bytes().all(|b| b.is_ascii_hexdigit()))
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    fn start(step: &str) -> CloudStart {
        CloudStart {
            step: step.to_owned(),
            ..CloudStart::default()
        }
    }

    fn known(v: Value) -> Answer {
        Answer::Known(CloudState::decode(&v).expect("a state"))
    }

    fn choose(logins: Value) -> Answer {
        known(
            json!({ "fly": { "step": "choose", "email": "sam@example.com", "orgs": [
            { "id": "o0", "name": "Acme", "slug": "acme", "personal": false, "canPay": false },
            { "id": "o1", "name": "Personal", "slug": "sam-lee", "personal": true, "canPay": true },
            { "id": "o2", "name": "Personal", "slug": "sam-old", "personal": true, "canPay": true },
        ] }, "logins": logins, "sharing": false }),
        )
    }

    fn runner(state: Value) -> Answer {
        let mut r = json!({ "runnerId": "cloud-0a1b2c3d", "name": "Cloud", "org": "Personal",
            "region": "lhr", "app": "threadbear-abc", "createdAt": 1, "keyExpiresAt": 2 });
        for (k, v) in state.as_object().expect("an object") {
            r[k] = v.clone();
        }
        known(json!({ "fly": { "step": "idle" }, "runner": r, "logins": [], "sharing": false }))
    }

    fn labels(card: &Card) -> Vec<&str> {
        card.buttons.iter().map(|b| b.label.as_str()).collect()
    }

    fn window(answer: &Answer, picks: &Picks) -> Setup {
        setup(answer, picks, false)
    }

    fn sizes() -> Answer {
        known(json!({ "fly": { "step": "idle" }, "sizes": true }))
    }

    fn idle() -> Answer {
        known(json!({ "fly": { "step": "idle" } }))
    }

    #[test]
    fn it_says_what_it_is_then_where_then_connects() {
        let mut picks = Picks::default();
        let s = window(&idle(), &picks);
        assert_eq!((s.at, s.body), (WHAT, Body::Compare));
        assert_eq!(labels(&s.card), ["Choose where it runs"]);
        picks.page = Page::Where;
        let s = window(&sizes(), &picks);
        assert_eq!((s.at, s.body), (WHERE, Body::Provider(Some(Size::Small))));
        assert_eq!(labels(&s.card), ["Back", "Continue with Fly"]);
        picks.page = Page::Connect;
        let s = window(&sizes(), &picks);
        assert_eq!(
            (s.at, labels(&s.card)),
            (CONNECT, vec!["Back", "Connect Fly"])
        );
        assert!(matches!(&s.rows[0], Row::Fact("Machine", c)
            if c.starts_with("Small, about 2¢ an hour") && c.contains("US$1.50")));
        // Still being asked, it doesn't jump ahead.
        assert_eq!(window(&Answer::Asking, &Picks::default()).at, WHAT);
    }

    #[test]
    fn the_size_picked_is_the_one_made_when_there_is_a_choice() {
        let mut picks = Picks {
            page: Page::Connect,
            size: Size::Large,
            ..Picks::default()
        };
        let machine = |a: &Answer, picks: &Picks| match &window(a, picks).rows[0] {
            Row::Fact(_, text) => text.clone(),
            other => panic!("{other:?}"),
        };
        assert!(machine(&sizes(), &picks).starts_with("Large, about 10¢"));
        assert!(machine(&idle(), &picks).starts_with("Small, about 2¢"));
        picks.org_settled = true;
        let made = |a: &Answer| match &window(a, &picks).card.buttons[1].press {
            Press::Create { size, .. } => *size,
            other => panic!("{other:?}"),
        };
        assert_eq!(made(&choose(json!([]))), Size::Small);
        let Answer::Known(mut state) = choose(json!([])) else {
            unreachable!()
        };
        state.sizes = true;
        assert_eq!(made(&Answer::Known(state)), Size::Large);
        let of = |v: Value| {
            let Answer::Known(s) = runner(v) else {
                unreachable!()
            };
            s.runner.and_then(|r| r.size)
        };
        assert_eq!(of(json!({ "size": "medium" })), Some(Size::Medium));
        assert_eq!(of(json!({})), Some(Size::Small));
        assert_eq!(of(json!({ "size": "vast" })), None);
    }

    #[test]
    fn another_provider_is_asked_for_by_name_and_back_leads_to_the_start() {
        let mut picks = Picks {
            page: Page::Agent,
            provider: " Hetzner ".into(),
            ..Picks::default()
        };
        let s = window(&idle(), &picks);
        assert!(matches!(&s.body, Body::Ask(w) if w[0].starts_with("Add Hetzner as a place")));
        assert_eq!(
            (s.at, labels(&s.card)),
            (WHERE, vec!["Back", "Open the thread"])
        );
        assert_eq!(picks.issue().0, "Let Cloud run on Hetzner");
        picks.provider.clear();
        assert_eq!(picks.issue().0, "Let Cloud run on another provider");
        picks.go_back();
        assert_eq!(picks.page, Page::Where);
        picks.go_back();
        picks.go_back();
        assert_eq!(picks.page, Page::What);
        picks = Picks {
            page: Page::Connect,
            org_settled: true,
            ..Picks::default()
        };
        picks.go_back();
        assert_eq!((picks.page, picks.org_settled), (Page::Connect, false));
    }

    #[test]
    fn a_sign_in_waits_with_its_page() {
        let a = known(json!({ "fly": { "step": "signIn", "url": "https://fly.io/x" } }));
        let s = window(&a, &Picks::default());
        assert_eq!((s.at, s.card.mark), (CONNECT, Mark::Spinner));
        assert_eq!(labels(&s.card), ["Back", "Open the page again"]);
        assert_eq!(
            s.card.buttons[1].press,
            Press::OpenPage("https://fly.io/x".into())
        );
    }

    #[test]
    fn the_first_org_that_can_pay_is_picked() {
        let s = window(&choose(json!([])), &Picks::default());
        assert_eq!((s.at, s.card.title.as_str()), (PAYS, "Who pays for Cloud?"));
        assert_eq!(s.card.text, "Signed in to Fly as sam@example.com");
        let rows: Vec<_> = (s.card.orgs.iter())
            .map(|o| (o.label.as_str(), o.note, o.picked))
            .collect();
        assert_eq!(
            rows,
            [
                ("Acme (acme)", "No card yet", false),
                ("Personal (sam-lee)", "Card on file", true),
                ("Personal (sam-old)", "Card on file", false),
            ]
        );
        assert_eq!(labels(&s.card), ["Back", "Use Personal"]);
        // Another picked, and one that can't pay never is.
        let use_of = |id: &str| {
            let picks = Picks {
                org: Some(id.into()),
                ..Picks::default()
            };
            window(&choose(json!([])), &picks).card.buttons[1]
                .press
                .clone()
        };
        assert_eq!(use_of("o2"), Press::UseOrg("o2".into()));
        assert_eq!(use_of("o0"), Press::UseOrg("o1".into()));
    }

    #[test]
    fn no_card_anywhere_leads_to_flys_billing() {
        let a = known(
            json!({ "fly": { "step": "choose", "email": "sam@example.com", "orgs": [
            { "id": "o0", "name": "Acme", "slug": "acme", "canPay": false } ] } }),
        );
        // Even with an org settled before: there's nobody to pay.
        let picks = Picks {
            org: Some("o0".into()),
            org_settled: true,
            ..Picks::default()
        };
        let s = window(&a, &picks);
        assert_eq!(s.at, PAYS);
        assert_eq!(
            labels(&s.card),
            ["Back", "Check again", "Add a card on fly.io"]
        );
        assert_eq!(
            s.card.buttons[2].press,
            Press::Page("https://fly.io/dashboard/acme/billing".into())
        );
    }

    #[test]
    fn the_logins_are_asked_about_by_name() {
        let picks = Picks {
            org_settled: true,
            ..Picks::default()
        };
        let s = window(&choose(json!(["a@x.com", "b@x.com", "c@x.com"])), &picks);
        assert_eq!(s.at, LOGINS);
        assert!(
            s.card.text.starts_with("a@x.com, b@x.com and c@x.com."),
            "{}",
            s.card.text
        );
        assert_eq!(
            labels(&s.card),
            ["Back", "Create without them", "Allow and create Cloud"]
        );
        let create = |share| Press::Create {
            org: "o1".into(),
            share,
            size: Size::Small,
        };
        assert_eq!(s.card.buttons[1].press, create(false));
        assert_eq!(s.card.buttons[2].press, create(true));
        let c = window(&choose(json!([])), &picks).card;
        assert_eq!(labels(&c), ["Back", "Create Cloud"]);
        assert!(c.text.contains("no Claude login yet") && c.text.contains("Settings > Runners"));
        assert_eq!(c.buttons[1].press, create(false));
    }

    #[test]
    fn being_made_says_how_far_it_is() {
        let making = |state: &str, picks: &Picks| window(&runner(json!({ "state": state })), picks);
        let s = making("creating", &Picks::default());
        assert_eq!((s.at, s.card.title.as_str()), (CREATE, "Creating Cloud"));
        assert_eq!(labels(&s.card), ["Cancel and delete it"]);
        assert!(matches!(&s.rows[..], [Row::Now(m), Row::Next(_)] if m.contains("machine")));
        let s = making("booting", &Picks::default());
        assert!(matches!(&s.rows[..], [Row::Done(_), Row::Now(t)] if t.contains("Claude Code")));
        let left = Picks {
            fly_signed_in: true,
            ..Picks::default()
        };
        assert!(making("creating", &left)
            .card
            .text
            .ends_with(STILL_SIGNED_IN));
    }

    #[test]
    fn once_ready_it_goes_on_to_a_thread() {
        let ready = runner(json!({ "state": "ready" }));
        let s = setup(&ready, &Picks::default(), false);
        assert_eq!(
            (s.at, s.card.title.as_str()),
            (STEPS.len(), "Cloud is ready")
        );
        assert_eq!(s.card.buttons[0].press, Press::Start);
        // Not said to have logins it wasn't given.
        assert!(
            matches!(&s.rows[..], [Row::Done(_), Row::Next(t)] if t.contains("no Claude login"))
        );
        let s = setup(&ready, &Picks::default(), true);
        assert_eq!(s.card.buttons[0].press, Press::Close);
    }

    #[test]
    fn what_went_wrong_can_be_tried_again() {
        let of = |v: Value| window(&runner(v), &Picks::default());
        let s = of(json!({ "state": "failed", "error": "No room." }));
        assert_eq!(
            (s.at, s.card.text.as_str()),
            (CREATE, "No room. Nothing is left on Fly.")
        );
        assert_eq!(labels(&s.card), ["Try again"]);
        assert_eq!(s.card.buttons[0].press, Press::Connect);
        let s = of(json!({ "state": "removing", "error": "Late." }));
        assert!(s
            .card
            .text
            .starts_with("Late. What was made is being deleted"));
        let s = of(json!({ "state": "removing" }));
        assert_eq!(
            (s.at, s.card.title.as_str()),
            (CONNECT, "Cloud is being deleted")
        );
        let s = of(json!({ "state": "removing", "refused": true }));
        assert!(s.card.text.contains("threadbear-abc"));
        assert_eq!(labels(&s.card), ["I've deleted it", "Open fly.io"]);
        let a = known(json!({ "fly": { "step": "failed", "message": "Ran out of time." } }));
        let c = window(&a, &Picks::default()).card;
        assert_eq!(
            (c.text.as_str(), labels(&c)),
            ("Ran out of time.", vec!["Try again"])
        );
    }

    #[test]
    fn a_new_sign_in_takes_over_from_an_old_failure() {
        let Answer::Known(mut s) = runner(json!({ "state": "failed", "error": "No room." })) else {
            unreachable!()
        };
        s.fly = Fly::SignIn {
            url: "https://fly.io/x".into(),
        };
        let a = Answer::Known(s);
        assert_eq!(window(&a, &Picks::default()).at, CONNECT);
        assert_eq!(
            start_card(&start("setup"), &a).title,
            "Cloud isn't set up yet"
        );
    }

    #[test]
    fn a_waiting_thread_has_one_line_and_the_way_to_the_window() {
        let held = |a: &Answer| start_card(&start("setup"), a);
        let c = held(&idle());
        assert_eq!(labels(&c), ["Finish setup", "Run on this Mac"]);
        assert_eq!(c.buttons[0].press, Press::Show);
        for state in ["creating", "booting"] {
            let c = held(&runner(json!({ "state": state })));
            assert_eq!(
                (c.mark, c.title.as_str()),
                (Mark::Spinner, "Creating Cloud")
            );
            assert_eq!(labels(&c), ["Show setup", "Run on this Mac"]);
        }
        let c = held(&runner(json!({ "state": "failed", "error": "No room." })));
        assert_eq!(
            (c.title.as_str(), c.buttons[0].press.clone()),
            ("Cloud couldn't be set up", Press::Show)
        );
        assert_eq!(
            held(&runner(json!({ "state": "ready" }))).title,
            "Starting on Cloud"
        );
        let c = start_card(&start("starting"), &Answer::Asking);
        assert_eq!((c.mark, c.buttons.len()), (Mark::Spinner, 0));
    }

    #[test]
    fn github_asks_then_shows_its_code() {
        let mut s = start("github");
        s.repo = Some("acme/website".into());
        let c = start_card(&s, &Answer::Asking);
        assert_eq!(c.title, "Cloud needs GitHub to fetch acme/website");
        assert_eq!(labels(&c), ["Connect GitHub", "Run on this Mac"]);
        s.message = Some("That code ran out.".into());
        let c = start_card(&s, &Answer::Asking);
        assert_eq!(c.text, "That code ran out.");
        let code = json!({ "fly": { "step": "idle" }, "github": { "code": "ABCD-1234", "url": "https://github.com/login/device" } });
        let c = start_card(&s, &known(code));
        assert_eq!(c.code.as_deref(), Some("ABCD-1234"));
        assert_eq!(labels(&c), ["Copy code and open GitHub", "Run on this Mac"]);
    }

    #[test]
    fn a_failed_or_unknown_step_has_a_way_out() {
        let mut s = start("failed");
        s.message = Some("Cloud has no login for sam@example.com.".into());
        let c = start_card(&s, &Answer::Asking);
        assert_eq!(c.text, "Cloud has no login for sam@example.com.");
        assert_eq!(c.buttons[0].press, Press::Retry);
        for (step, answer) in [
            ("later", Answer::Asking),
            ("setup", Answer::Asking),
            ("setup", Answer::Off("Off.".into())),
        ] {
            let c = start_card(&start(step), &answer);
            assert_eq!(labels(&c), ["Run on this Mac"]);
        }
    }

    #[test]
    fn the_menu_says_when_it_isnt_ready() {
        let note = |a: Answer| a.state().and_then(CloudState::menu_note);
        assert_eq!(note(idle()), Some("Set up…"));
        assert_eq!(
            note(runner(json!({ "state": "booting" }))),
            Some("Setting up…")
        );
        assert_eq!(note(runner(json!({ "state": "failed" }))), Some("Set up…"));
        assert_eq!(note(runner(json!({ "state": "ready" }))), None);
    }

    #[test]
    fn the_hint_says_when_it_starts_and_leads_to_the_window() {
        let of = |a: &Answer| (hint("website", a.state()), hint_link(a.state()));
        let not_yet = "Starts in website on Cloud once it's set up.".to_owned();
        assert_eq!(of(&idle()), (not_yet.clone(), Some("Set up…")));
        assert_eq!(
            of(&runner(json!({ "state": "failed" }))),
            (not_yet, Some("Set up…"))
        );
        assert_eq!(
            of(&runner(json!({ "state": "booting" }))),
            (
                "Creating Cloud. Your message goes when it's ready.".to_owned(),
                Some("Show setup")
            )
        );
        assert_eq!(
            of(&runner(json!({ "state": "ready" }))),
            ("Starts in website on Cloud.".to_owned(), None)
        );
    }

    #[test]
    fn odd_answers_are_read_leniently() {
        assert_eq!(CloudState::decode(&json!({})), None);
        let s = CloudState::decode(
            &json!({ "fly": { "step": "later" }, "runner": { "name": 4 }, "logins": [1, "a@x.com"] }),
        );
        let s = s.expect("a state");
        assert_eq!(
            (s.fly, s.runner, s.logins),
            (Fly::Idle, None, vec!["a@x.com".to_owned()])
        );
        let s = CloudState::decode(&json!({ "fly": {}, "github": "?" })).expect("a state");
        assert_eq!(s.github, None);
    }

    #[test]
    fn a_cloud_runner_is_known_by_its_id() {
        assert!(is_cloud_runner("cloud-0a1b2c3d"));
        assert!(!is_cloud_runner("cloud-mini") && !is_cloud_runner("0a1b2c3d"));
    }
}
