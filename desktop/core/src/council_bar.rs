//! A running council over the message box (protocol threads.md, "A
//! council"): a bear per model sitting behind the box as if it were their
//! table, and in the box's top the stages, Alone, Measuring, Attacks and
//! Chair, with the one it's at lit, the minutes so far, and Finish now and
//! Stop. The runner sends `council` on the thread's summary while one runs
//! and drops it once it ends. Mike picked the bears on 25 Dec 2026 over a
//! round table in a card and a small table from above, and the stages over a
//! live group chat and a status note per stage (20 Dec). How they look and
//! move, on every app: docs/council-design/bears/README.md.

use serde::Deserialize;

/// The thread summary's `council`, read leniently: a stage this app doesn't
/// know lights no dot, and the rest still draws.
#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub struct CouncilProgress {
    #[serde(default)]
    pub stage: String,
    #[serde(default)]
    pub started_at: String,
    /// Only from round 3, which loops back through Measuring and Attacks.
    #[serde(default)]
    pub round: Option<u32>,
    /// Finish now was pressed: the chair decides on what there is.
    #[serde(default)]
    pub finishing: bool,
    /// Finish now would do something: before the chair, not yet pressed.
    #[serde(default)]
    pub can_finish: bool,
    #[serde(default)]
    pub models: Vec<CouncilModel>,
}

#[derive(Clone, Debug, Default, Deserialize, PartialEq)]
pub struct CouncilModel {
    #[serde(default)]
    pub name: String,
    /// The runner's own short line ("Grok running Evidence 1").
    #[serde(default)]
    pub status: String,
    /// What its bear is doing (`Pose`): absent from an older runner.
    #[serde(default)]
    pub pose: Option<String>,
    /// Working now.
    #[serde(default)]
    pub active: bool,
    /// Dropped out, ran short or gave no reply.
    #[serde(default)]
    pub out: bool,
}

/// The four stages in order, as the bar labels them. The answer itself is
/// the thread's next reply, so it has no dot.
pub const STAGES: [(&str, &str); 4] = [
    ("alone", "Alone"),
    ("measuring", "Measuring"),
    ("attacks", "Attacks"),
    ("chair", "Chair"),
];

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum StageMark {
    Done,
    Now,
    Ahead,
}

/// What a press on the bar asked for, until the runner's next summary says
/// it took (Finish now: `finishing`; Stop: no `council`).
#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum CouncilPress {
    Finish,
    Stop,
}

impl CouncilPress {
    /// The message it sends, as typing it would.
    pub fn command(self) -> &'static str {
        match self {
            Self::Finish => "/council finish",
            Self::Stop => "/council stop",
        }
    }
}

pub const FINISH_TIP: &str =
    "Stop what's still working and have the chair decide on what there is so far.";
pub const STOP_TIP: &str = "End the council now, with no answer.";

impl CouncilProgress {
    /// Each stage's mark, in STAGES order.
    pub fn marks(&self) -> [StageMark; 4] {
        let at = STAGES.iter().position(|(key, _)| *key == self.stage);
        std::array::from_fn(|i| match at {
            Some(at) if i < at => StageMark::Done,
            Some(at) if i == at => StageMark::Now,
            _ => StageMark::Ahead,
        })
    }

    /// The label under a stage: Attacks says which round from round 3.
    pub fn label(&self, i: usize) -> String {
        let (key, label) = STAGES[i];
        match self.round {
            Some(r) if key == "attacks" && r >= 3 => format!("{label} (round {r})"),
            _ => label.to_owned(),
        }
    }

    /// "16 min so far", from when it started.
    pub fn so_far(&self, now_ms: i64) -> String {
        let Some(start) = crate::inbox::parse_ms(&self.started_at) else {
            return String::new();
        };
        let mins = ((now_ms - start).max(0) / 60_000).max(1);
        if mins < 60 {
            format!("{mins} min so far")
        } else {
            format!("{} h {} min so far", mins / 60, mins % 60)
        }
    }

    /// What the bar says of a press the runner hasn't shown yet, or of
    /// Finish now once it has.
    pub fn pending_words(&self, pressed: Option<CouncilPress>) -> Option<&'static str> {
        match pressed {
            Some(CouncilPress::Stop) => Some("Stopping…"),
            Some(CouncilPress::Finish) => Some("Finishing early…"),
            None if self.finishing => Some("Finishing early"),
            None => None,
        }
    }

    /// Whether Finish now shows, and whether it can be pressed.
    pub fn finish_button(&self, pressed: Option<CouncilPress>) -> Option<bool> {
        (self.can_finish || pressed == Some(CouncilPress::Finish)).then_some(pressed.is_none())
    }

    /// A press stands until the summary shows it took: Finish now once the
    /// runner says it's finishing, Stop once the council is gone.
    pub fn press_taken(&self, pressed: CouncilPress) -> bool {
        match pressed {
            CouncilPress::Finish => self.finishing,
            CouncilPress::Stop => false,
        }
    }
}

/// Whose bear it is: the fur, and the logo on its badge.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Bear {
    Claude,
    Codex,
    Grok,
    Gemini,
    OpenCode,
    /// A lab with no picture of its own: Threadbear's green, no logo.
    Plain,
}

#[derive(Clone, Copy, Debug, PartialEq, Eq)]
pub enum Pose {
    Writing,
    Sitting,
    /// Taking turns to talk and throw paper planes.
    Arguing,
    Holding,
    Measuring,
    Judging,
    Asleep,
}

/// A picture in shared/art/council.
#[derive(Clone, Copy, Debug, PartialEq, Eq, Hash)]
pub enum Picture {
    Writing,
    Sitting,
    Talking,
    Holding,
    Measuring,
    Judging,
    Asleep,
}

impl Pose {
    /// Its picture while it isn't its turn to talk.
    pub fn picture(self) -> Picture {
        match self {
            Self::Writing => Picture::Writing,
            Self::Sitting | Self::Arguing => Picture::Sitting,
            Self::Holding => Picture::Holding,
            Self::Measuring => Picture::Measuring,
            Self::Judging => Picture::Judging,
            Self::Asleep => Picture::Asleep,
        }
    }
}

impl CouncilModel {
    pub fn bear(&self) -> Bear {
        let name = self.name.to_lowercase();
        let has = |part: &str| name.contains(part);
        if has("claude") {
            Bear::Claude
        } else if has("codex") || has("gpt") {
            Bear::Codex
        } else if has("grok") {
            Bear::Grok
        } else if has("gemini") {
            Bear::Gemini
        } else if has("opencode") {
            Bear::OpenCode
        } else {
            Bear::Plain
        }
    }

    /// The runner's word for it, or what can be told without one.
    pub fn pose(&self) -> Pose {
        match self.pose.as_deref() {
            Some("writing") => Pose::Writing,
            Some("sitting") => Pose::Sitting,
            Some("arguing") => Pose::Arguing,
            Some("holding") => Pose::Holding,
            Some("measuring") => Pose::Measuring,
            Some("judging") => Pose::Judging,
            Some("asleep") => Pose::Asleep,
            _ if self.out => Pose::Asleep,
            _ if self.active => Pose::Writing,
            _ => Pose::Sitting,
        }
    }

    /// Its status without the name it starts with, for under the name.
    pub fn doing(&self) -> &str {
        self.status
            .strip_prefix(self.name.as_str())
            .map(str::trim_start)
            .filter(|rest| !rest.is_empty())
            .unwrap_or(&self.status)
    }
}

impl CouncilProgress {
    /// The models from left to right: as sent, but the chair third.
    pub fn seated(&self) -> Vec<&CouncilModel> {
        let (chair, mut row): (Vec<_>, Vec<_>) =
            self.models.iter().partition(|m| m.pose() == Pose::Judging);
        for model in chair {
            row.insert(row.len().min(2), model);
        }
        row
    }
}

/// One turn to talk while they argue, in seconds.
const BEAT: f32 = 1.5;
const TALKS: f32 = 1.05;
const MOUTH: f32 = 0.15;
const THROWN: f32 = 0.42;
const LANDS: f32 = 1.04;
const PLANE_ARC: f32 = 37.;
/// A new pose's hop: how high, in points, and how long.
const POSE_HOP: (f32, f32) = (9., 0.34);
const HIT_HOP: (f32, f32) = (7., 0.26);
const GAVEL_HOP: (f32, f32) = (5., 0.2);
const GAVEL_EVERY: f32 = 1.7;

/// Where a bear is and which picture it shows, `dx` and `dy` in points from
/// where it sits.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Moved {
    pub picture: Picture,
    pub dx: f32,
    pub dy: f32,
}

/// A paper plane in the air, from one place in the row to another.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Plane {
    pub from: usize,
    pub to: usize,
    /// How far across it is, 0 to 1.
    pub along: f32,
    /// How far over the straight line there, in points.
    pub lift: f32,
    /// Its turn in degrees, clockwise, flying right.
    pub turn: f32,
}

#[derive(Clone, Debug, PartialEq)]
pub struct Scene {
    pub bears: Vec<Moved>,
    /// Who has a speech bubble.
    pub talking: Option<usize>,
    pub plane: Option<Plane>,
}

/// A hop `at` seconds into it: up and down once, 0 before and after.
fn hop(at: f32, (high, long): (f32, f32)) -> f32 {
    if (0. ..long).contains(&at) {
        -high * (at / long * std::f32::consts::PI).sin()
    } else {
        0.
    }
}

/// The row at `t` seconds: each bear's pose and how long it's been in it
/// (None from the start, which hops nothing).
pub fn scene(row: &[(Pose, Option<f32>)], t: f32) -> Scene {
    let awake = |i: &usize| row[*i].0 != Pose::Asleep;
    let arguing: Vec<usize> = (0..row.len())
        .filter(|i| row[*i].0 == Pose::Arguing)
        .collect();
    let beat = (t / BEAT).max(0.) as usize;
    let into = t.max(0.) - beat as f32 * BEAT;
    let speaker = (!arguing.is_empty()).then(|| arguing[beat % arguing.len()]);
    let target = speaker.and_then(|s| {
        let others: Vec<usize> = (0..row.len()).filter(|i| *i != s).filter(awake).collect();
        (!others.is_empty()).then(|| others[beat % others.len()])
    });
    let bears = row
        .iter()
        .enumerate()
        .map(|(i, (pose, since))| {
            let n = i as f32;
            let (mut dx, mut dy) = match pose {
                Pose::Asleep => (0., 0.),
                Pose::Writing => (0.7 * (13. * t + 2. * n).sin(), 0.9 * (9. * t + n).sin()),
                _ => (0., 1.1 * (1.9 * t + 1.7 * n).sin()),
            };
            if *pose == Pose::Judging {
                dy += hop(t.max(0.) % GAVEL_EVERY, GAVEL_HOP);
            }
            if let Some(since) = since {
                dy += hop(*since, POSE_HOP);
            }
            if target == Some(i) {
                dy += hop(into - LANDS, HIT_HOP);
            }
            let open =
                speaker == Some(i) && into < TALKS && ((into / MOUTH) as u32).is_multiple_of(2);
            if open {
                dx = 0.;
            }
            Moved {
                picture: if open {
                    Picture::Talking
                } else {
                    pose.picture()
                },
                dx,
                dy,
            }
        })
        .collect();
    let plane = speaker.zip(target).and_then(|(from, to)| {
        let along = (into - THROWN) / (LANDS - THROWN);
        (0. ..1.).contains(&along).then_some(Plane {
            from,
            to,
            along,
            lift: PLANE_ARC * 4. * along * (1. - along),
            turn: -18. + 50. * along,
        })
    });
    Scene {
        bears,
        talking: speaker.filter(|_| into < TALKS),
        plane,
    }
}

/// One z over a sleeping bear.
#[derive(Clone, Copy, Debug, PartialEq)]
pub struct Snore {
    /// How far it's drifted from the ear, in points.
    pub dx: f32,
    pub dy: f32,
    pub opacity: f32,
    pub size: f32,
}

/// The two z's at `t` seconds, each drifting up and fading over 2.6 s.
pub fn snores(t: f32) -> [Snore; 2] {
    [(0., 6.), (1.1, 8.)].map(|(late, size)| {
        let k = ((t - late).max(0.) % 2.6) / 2.6;
        Snore {
            dx: 14. * k,
            dy: -26. * k,
            opacity: 0.9 * (k / 0.25).min((1. - k) / 0.75).clamp(0., 1.),
            size,
        }
    })
}

/// The row with nothing moving, for Reduce Motion.
pub fn still(row: &[Pose]) -> Scene {
    Scene {
        bears: row
            .iter()
            .map(|pose| Moved {
                picture: pose.picture(),
                dx: 0.,
                dy: 0.,
            })
            .collect(),
        talking: None,
        plane: None,
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    fn bar(stage: &str) -> CouncilProgress {
        serde_json::from_value(serde_json::json!({
            "stage": stage,
            "startedAt": "2026-12-20T10:00:00.000Z",
            "canFinish": true,
            "models": [{ "name": "Grok", "status": "Grok running Evidence 1", "active": true }, { "name": "Codex", "status": "Codex dropped out", "out": true }],
        }))
        .unwrap()
    }

    #[test]
    fn marks_light_the_stage_it_is_at() {
        use StageMark::*;
        assert_eq!(bar("measuring").marks(), [Done, Now, Ahead, Ahead]);
        assert_eq!(bar("chair").marks(), [Done, Done, Done, Now]);
        assert_eq!(
            bar("answer").marks(),
            [Ahead; 4],
            "a stage it doesn't know lights none"
        );
    }

    #[test]
    fn minutes_so_far_and_round_three() {
        let b = bar("attacks");
        let start = crate::inbox::parse_ms(&b.started_at).unwrap();
        assert_eq!(b.so_far(start + 10_000), "1 min so far");
        assert_eq!(b.so_far(start + 16 * 60_000 + 5_000), "16 min so far");
        assert_eq!(b.so_far(start + 75 * 60_000), "1 h 15 min so far");
        assert_eq!(b.label(2), "Attacks");
        let three = CouncilProgress {
            round: Some(3),
            ..b
        };
        assert_eq!(three.label(2), "Attacks (round 3)");
        assert!(three.models[0].active && three.models[1].out);
    }

    #[test]
    fn a_press_shows_at_once_and_stands_until_it_took() {
        let b = bar("alone");
        assert_eq!(b.finish_button(None), Some(true));
        assert_eq!(
            b.finish_button(Some(CouncilPress::Finish)),
            Some(false),
            "shown, not pressable twice"
        );
        assert_eq!(b.pending_words(Some(CouncilPress::Stop)), Some("Stopping…"));
        assert!(!b.press_taken(CouncilPress::Finish));
        let finishing = CouncilProgress {
            finishing: true,
            can_finish: false,
            ..b
        };
        assert!(finishing.press_taken(CouncilPress::Finish));
        assert_eq!(finishing.finish_button(None), None, "gone once taken");
        assert_eq!(finishing.pending_words(None), Some("Finishing early"));
        assert_eq!(CouncilPress::Stop.command(), "/council stop");
    }

    fn model(name: &str, status: &str, pose: Option<&str>) -> CouncilModel {
        CouncilModel {
            name: name.into(),
            status: status.into(),
            pose: pose.map(str::to_owned),
            ..Default::default()
        }
    }

    #[test]
    fn a_bear_per_model_with_the_chair_third() {
        let b = CouncilProgress {
            models: vec![
                model("Codex", "Codex held its position", Some("holding")),
                model("GPT", "GPT changed position", Some("sitting")),
                model("Mistral", "Mistral held its position", Some("holding")),
                model("Claude", "Claude deciding", Some("judging")),
            ],
            ..Default::default()
        };
        let row: Vec<_> = b
            .seated()
            .iter()
            .map(|m| (m.bear(), m.pose(), m.doing()))
            .collect();
        assert_eq!(
            row,
            [
                (Bear::Codex, Pose::Holding, "held its position"),
                (Bear::Codex, Pose::Sitting, "changed position"),
                (Bear::Claude, Pose::Judging, "deciding"),
                (Bear::Plain, Pose::Holding, "held its position"),
            ]
        );
        let alone = CouncilProgress {
            models: vec![model("Claude", "Claude deciding", Some("judging"))],
            ..Default::default()
        };
        assert_eq!(alone.seated().len(), 1);
    }

    #[test]
    fn a_pose_it_doesnt_know_goes_by_what_it_can_tell() {
        let old = bar("measuring");
        assert_eq!(old.models[0].pose(), Pose::Writing, "active");
        assert_eq!(old.models[1].pose(), Pose::Asleep, "out");
        assert_eq!(
            model("Grok", "Grok", Some("juggling")).pose(),
            Pose::Sitting
        );
        assert_eq!(model("Grok", "Grok", None).doing(), "Grok", "never empty");
    }

    #[test]
    fn they_take_turns_and_never_throw_at_one_asleep() {
        let row = [
            (Pose::Arguing, None),
            (Pose::Asleep, None),
            (Pose::Arguing, None),
        ];
        for beat in 0..6 {
            let start = beat as f32 * BEAT;
            let talks = scene(&row, start + 0.01);
            let speaker = if beat % 2 == 0 { 0 } else { 2 };
            assert_eq!(talks.talking, Some(speaker));
            assert_eq!(talks.bears[speaker].picture, Picture::Talking);
            assert_eq!(talks.plane, None, "it says something first");
            let plane = scene(&row, start + 0.7).plane.unwrap();
            assert_eq!((plane.from, plane.to), (speaker, 2 - speaker));
            let quiet = scene(&row, start + 1.4);
            assert_eq!((quiet.talking, quiet.plane), (None, None));
            assert_eq!(quiet.bears[1].dy, 0., "asleep, it's still");
        }
        let lonely = scene(&[(Pose::Arguing, None), (Pose::Asleep, None)], 0.7);
        assert_eq!((lonely.talking, lonely.plane), (Some(0), None));
        assert_eq!(scene(&[], 3.).bears, []);
    }

    #[test]
    fn a_new_pose_hops_once() {
        let at = |since| scene(&[(Pose::Holding, since)], 0.).bears[0].dy;
        assert_eq!(at(None), 0.);
        assert!(at(Some(0.17)) < -8.9);
        assert_eq!(at(Some(0.4)), 0.);
        assert_eq!(still(&[Pose::Arguing]).bears[0].picture, Picture::Sitting);
    }
}
