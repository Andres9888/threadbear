// The quilt over the window: the celebration as a square is sewn on, or one
// after another as the ones waiting are, the quilts as they hang, and the
// share animation with its buttons. A view of its
// own, so its frames redraw it and the window's root, never the sidebar or
// the transcript (as confetti.rs).
mod hanging;
mod pictures;
mod words;

use super::art::{ShareArtist, Sheet, BINDING};
use super::paint::{self, Bars, Stage};
use crate::app::Threadbear;
use crate::highlights::tipped;
use crate::icons;
use gpui_kit::component::{h_flex, v_flex, Sizable as _};
use gpui_kit::prelude::*;
use gpui_kit::*;
use hanging::Tag;
use pictures::Pictures;
use std::path::PathBuf;
use std::sync::Arc;
use std::time::{Duration, Instant};
use threadbear_core::quilt::{
    self as rules, beat, Camera, Fluff, Patch, Played, Quilt, Share, Spot, ALL, QUILTS, SQUARES,
};
use words::button;

/// The quilt's own colours, the same in the light look: it's always on a
/// dark page.
const WHITE: u32 = 0xf2f2f3;
const MUTED: u32 = 0xa5a5ab;
const BLUE: u32 = 0x0a84ff;
const GREEN: u32 = 0x32d74b;

/// Sizes in the mockup's 1280 by 820 window, scaled to this one.
const QUILT: f32 = 560.;
const GAP: f32 = 112.;
const SIDE: f32 = 400.;
const SHARE: (f32, f32) = (800., 450.);
/// How far the green binding goes past the squares.
const EDGE: f32 = BINDING * QUILT / rules::SIDE as f32;

#[derive(Clone, Copy, Debug, PartialEq)]
pub(crate) enum Page {
    Celebration(usize),
    Hanging,
    Share,
}

/// The share animation's video, made the first time it's asked for.
#[derive(Default)]
enum Video {
    #[default]
    No,
    Making,
    Made(PathBuf),
    Failed,
}

/// What the video's for, once it's made.
#[derive(Clone, Copy, PartialEq)]
enum For {
    Copy,
    Save,
    Post,
}

/// Which share button says what it did, for a moment.
#[derive(Clone, Copy, PartialEq)]
enum Done {
    CopiedVideo,
    CopiedPicture,
    Posted,
}

#[derive(Default)]
struct Sharing {
    artist: Option<Arc<ShareArtist>>,
    share: Option<Share>,
    front: Option<Arc<RenderImage>>,
    /// The frame before, kept until the next one's up: the window may still
    /// be drawing it.
    before: Option<Arc<RenderImage>>,
    drawing: bool,
    /// Where in the animation the newest frame is from, so a held one is drawn
    /// only once.
    drawn_at: Option<f32>,
    video: Video,
    wanted: Option<For>,
    saved: Option<PathBuf>,
    done: Option<Done>,
}

pub(crate) struct QuiltView {
    app: WeakEntity<Threadbear>,
    quilt: Quilt,
    pub(crate) page: Page,
    /// The quilt that's up.
    which: usize,
    /// The square being celebrated, the last to go on when it's shared.
    celebrated: Option<usize>,
    /// The squares that have had their party here.
    played: Played,
    /// The rest of the squares waiting go on after this one: the quilt was
    /// opened to see them, not just to celebrate a big one.
    going_on: bool,
    sheets: [Option<Arc<Sheet>>; QUILTS],
    /// The quilt that's up, the next square's, and the other quilt's.
    up: Option<Pictures>,
    next: Option<Pictures>,
    other: Option<Pictures>,
    /// The square `next` was asked to be drawn for.
    asked_next: Option<usize>,
    /// When the page's motion started: once its pictures are ready.
    started: Option<Instant>,
    /// The thread's pulled tight: the words are up and the square's seen.
    pulled: bool,
    /// A click asked for the next square now.
    hurried: bool,
    /// Parties gone by with paper still in the air: when each pulled tight,
    /// and its place.
    bursts: Vec<(Instant, usize)>,
    /// When it last turned to the other quilt.
    turned: Option<Instant>,
    /// Turning to the other as soon as it's drawn.
    turning_to: Option<usize>,
    /// When the quilt set off for the middle of the page, after a party.
    gliding: Option<Instant>,
    /// The place last pointed at, which keeps the tag.
    pointed: Option<usize>,
    tag: Option<Tag>,
    lifted: [f32; SQUARES],
    last_frame: Instant,
    sharing: Sharing,
    focus: FocusHandle,
    /// The seconds to draw at, for scripts' pictures.
    pub(crate) held_at: Option<f32>,
}

impl QuiltView {
    pub(crate) fn new(
        app: WeakEntity<Threadbear>,
        quilt: Quilt,
        page: Page,
        cx: &mut Context<Self>,
    ) -> Self {
        let (which, celebrated) = match page {
            Page::Celebration(square) => (rules::quilt_of(square), Some(square)),
            _ => (quilt.working_on(), None),
        };
        let mut view = QuiltView {
            app,
            quilt,
            page,
            which,
            celebrated,
            played: [false; ALL],
            going_on: false,
            sheets: Default::default(),
            up: None,
            next: None,
            other: None,
            asked_next: None,
            started: None,
            pulled: false,
            hurried: false,
            bursts: Vec::new(),
            turned: None,
            turning_to: None,
            gliding: None,
            pointed: None,
            tag: None,
            lifted: [0.; SQUARES],
            last_frame: Instant::now(),
            sharing: Sharing::default(),
            focus: cx.focus_handle(),
            held_at: None,
        };
        view.draw_pictures(which, celebrated, cx);
        view.draw_other(cx);
        view
    }

    pub(crate) fn focus(&self) -> &FocusHandle {
        &self.focus
    }

    /// The ones waiting go on one after another: it was opened to see them.
    pub(crate) fn play_the_rest(&mut self) {
        self.going_on = true;
    }

    /// The runner's newest: a square earned while the quilt hangs there has
    /// its party now.
    pub(crate) fn update_quilt(&mut self, quilt: Quilt, cx: &mut Context<Self>) {
        let sewn = |quilt: &Quilt, played| [0, 1].map(|q| quilt.sewn_on(q, played));
        let was = sewn(&self.quilt, &self.played);
        let had = self.quilt.quilts();
        self.quilt = quilt;
        if self.page == Page::Hanging {
            let now = sewn(&self.quilt, &self.played);
            let waiting = self.quilt.waiting(&self.played);
            if let Some(new) = waiting.first().filter(|_| self.going_on) {
                self.celebrate(*new, cx);
            } else if was != now {
                self.draw_pictures(self.which, None, cx);
                self.draw_other(cx);
            } else if had != self.quilt.quilts() {
                self.draw_other(cx);
            }
        }
        cx.notify();
    }

    /// The squares still to go on after this one.
    fn still_waiting(&self) -> Vec<usize> {
        if self.going_on {
            self.quilt.waiting(&self.played)
        } else {
            Vec::new()
        }
    }

    /// A party for a square, from the start.
    fn celebrate(&mut self, new: usize, cx: &mut Context<Self>) {
        self.which = rules::quilt_of(new);
        self.celebrated = Some(new);
        self.pulled = false;
        self.hurried = false;
        self.up_with(Page::Celebration(new));
        self.started = None;
        self.draw_pictures(self.which, Some(new), cx);
        cx.notify();
    }

    /// The next square drops in, once it's drawn. The quilt's already up, so
    /// it's only opened again for the other one.
    fn celebrate_next(&mut self, new: usize, now: Instant, cx: &mut Context<Self>) {
        let Some(drawn) = self.next.take_if(|p| p.new == Some(new)) else {
            return;
        };
        if let (Some(started), Some(last)) = (self.started, self.celebrated) {
            let tight = started + Duration::from_secs_f32(beat::TIGHT);
            self.bursts.push((tight, rules::on_quilt(last)));
        }
        let opened = if drawn.quilt == self.which {
            beat::OPEN
        } else {
            0.
        };
        self.which = drawn.quilt;
        self.celebrated = Some(new);
        self.pulled = false;
        self.hurried = false;
        self.up_with(Page::Celebration(new));
        self.started = now
            .checked_sub(Duration::from_secs_f32(opened))
            .or(Some(now));
        pictures::drop_later(self.up.replace(drawn), cx);
    }

    fn up_with(&mut self, page: Page) {
        self.page = page;
        self.gliding = None;
        self.pointed = None;
        self.tag = None;
        self.lifted = [0.; SQUARES];
        self.turned = None;
        self.turning_to = None;
        self.last_frame = Instant::now();
    }

    pub(super) fn share(&mut self, cx: &mut Context<Self>) {
        self.up_with(Page::Share);
        self.started = self.up.is_some().then(Instant::now);
        self.draw_share(cx);
        cx.notify();
    }

    /// The quilt as it hangs, once any square still waiting has gone on.
    pub(super) fn hang(&mut self, cx: &mut Context<Self>) {
        self.going_on = true;
        if let Some(new) = self.still_waiting().first() {
            return self.celebrate(*new, cx);
        }
        let last = self.celebrated.take();
        self.up_with(Page::Hanging);
        self.gliding = Some(Instant::now());
        self.pointed = last.map(rules::on_quilt);
        self.started = self.up.is_some().then(Instant::now);
        // Sewn on now, so it's lifted off the quilt as the rest are.
        if let Some(falling) = self.up.as_mut().and_then(|up| up.sprites.falling.take()) {
            falling.all().for_each(|image| cx.drop_image(image, None));
        }
        self.draw_other(cx);
        cx.notify();
    }

    /// Slides across to the other quilt.
    pub(crate) fn turn_to(&mut self, quilt: usize, cx: &mut Context<Self>) {
        if quilt == self.which || quilt >= self.quilt.quilts() || self.page != Page::Hanging {
            return;
        }
        if self.other.as_ref().is_none_or(|p| p.quilt != quilt) {
            self.turning_to = Some(quilt);
            return self.draw_other(cx);
        }
        std::mem::swap(&mut self.up, &mut self.other);
        self.which = quilt;
        self.up_with(Page::Hanging);
        self.turned = Some(Instant::now());
        self.started = self.turned;
        cx.notify();
    }

    fn tell_seen(&self, square: usize, cx: &mut Context<Self>) {
        let app = self.app.clone();
        cx.defer(move |cx| {
            app.update(cx, |app, cx| app.mark_quilt_seen(square, cx))
                .ok();
        });
    }

    fn draw_share(&mut self, cx: &mut Context<Self>) {
        let Some(sheet) = self.sheets[self.which].clone() else {
            return;
        };
        let threads = self
            .celebrated
            .and_then(rules::count_of)
            .unwrap_or(self.quilt.stats.threads);
        let share = Share::new(
            &Share::order(&self.quilt, self.which, self.celebrated),
            threads,
        );
        self.sharing.share = Some(share.clone());
        self.sharing.video = Video::No;
        self.sharing.saved = None;
        self.sharing.drawn_at = None;
        // Twice the points of a 600 point preview, and the size it's copied at.
        let scale = 4. / 3.;
        let made = cx
            .background_executor()
            .spawn(async move { ShareArtist::new(sheet, share, scale) });
        cx.spawn(async move |this, cx| {
            let artist = Arc::new(made.await);
            this.update(cx, |this, cx| {
                this.sharing.artist = Some(artist);
                this.started = Some(Instant::now());
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    pub(crate) fn close(&mut self, cx: &mut Context<Self>) {
        let app = self.app.clone();
        cx.defer(move |cx| {
            app.update(cx, |app, cx| app.close_quilt(cx)).ok();
        });
    }

    /// Gives the pictures' memory back, as it closes.
    pub(crate) fn drop_pictures(&mut self, cx: &mut Context<Self>) {
        let sharing = std::mem::take(&mut self.sharing);
        let shares = [sharing.front, sharing.before].into_iter().flatten();
        let drawn = [self.up.take(), self.next.take(), self.other.take()];
        let drawn = drawn.into_iter().flatten().flat_map(|p| p.sprites.all());
        for image in shares.chain(drawn) {
            cx.drop_image(image, None);
        }
    }

    fn seconds(&self, now: Instant) -> f32 {
        self.held_at.unwrap_or_else(|| {
            self.started
                .map_or(0., |at| now.duration_since(at).as_secs_f32())
        })
    }

    /// A click on the page: hurries the sewing along, then the next square,
    /// or closes.
    fn click_behind(&mut self, cx: &mut Context<Self>) {
        let celebrating = matches!(self.page, Page::Celebration(_));
        if celebrating && !self.pulled {
            if let Some(tight) = Instant::now().checked_sub(Duration::from_secs_f32(beat::TIGHT)) {
                self.started = Some(tight);
            }
            cx.notify();
        } else if celebrating && !self.still_waiting().is_empty() {
            self.hurried = true;
            cx.notify();
        } else {
            self.close(cx);
        }
    }

    // The share buttons.

    /// The still picture as a PNG, made off the main thread and copied.
    fn copy_picture(&mut self, cx: &mut Context<Self>) {
        let Some(artist) = self.sharing.artist.clone() else {
            return;
        };
        let png = cx.background_executor().spawn(async move { artist.png() });
        cx.spawn(async move |this, cx| {
            let Ok(png) = png.await else { return };
            this.update(cx, |this, cx| {
                cx.write_to_clipboard(ClipboardItem::new_image(&Image::from_bytes(
                    ImageFormat::Png,
                    png,
                )));
                this.say_done(Done::CopiedPicture, cx);
            })
            .ok();
        })
        .detach();
    }

    fn say_done(&mut self, done: Done, cx: &mut Context<Self>) {
        self.sharing.done = Some(done);
        cx.notify();
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(Duration::from_secs(3)).await;
            this.update(cx, |this, cx| {
                if this.sharing.done == Some(done) {
                    this.sharing.done = None;
                    cx.notify();
                }
            })
            .ok();
        })
        .detach();
    }

    /// X can't be handed a video, so it's copied and the post opened to paste
    /// it into.
    fn open_post(&self, cx: &mut Context<Self>) {
        let threads = self.sharing.share.as_ref().map_or(0, |s| s.threads);
        let text = format!("{} threads in Threadbear", rules::with_commas(threads));
        let text = text.replace(' ', "%20").replace(',', "%2C");
        crate::open_gate::open_web(&format!("https://x.com/intent/post?text={text}"), cx);
    }

    fn save(&mut self, cx: &mut Context<Self>) {
        if let Some(path) = self.sharing.saved.as_ref().filter(|p| p.exists()) {
            let path = path.to_string_lossy().into_owned();
            crate::open_gate::reveal(&path, crate::open_gate::Origin::ThisMac, cx);
        } else {
            self.with_video(For::Save, cx);
        }
    }

    /// Makes the video if it isn't yet, off the main thread, then does what
    /// it was last wanted for.
    fn with_video(&mut self, wanted: For, cx: &mut Context<Self>) {
        self.sharing.wanted = Some(wanted);
        match &self.sharing.video {
            Video::Made(path) if path.exists() => return self.use_video(&path.clone(), cx),
            Video::Making => return cx.notify(),
            Video::No | Video::Made(_) | Video::Failed => {}
        }
        let (Some(sheet), Some(share)) =
            (self.sheets[self.which].clone(), self.sharing.share.clone())
        else {
            return;
        };
        self.sharing.video = Video::Making;
        let made = cx.background_executor().spawn(async move {
            let film = super::video_file::encode(sheet, &share).map_err(|e| e.to_string())?;
            super::keep_video(share.threads, &film).map_err(|e| e.to_string())
        });
        cx.spawn(async move |this, cx| {
            let made = made.await;
            // Wayland takes a copy only from the app being used, so one made
            // while another was waits for this one again.
            while cx.update(|cx| cx.compositor_name() == "Wayland" && cx.active_window().is_none())
            {
                cx.background_executor()
                    .timer(Duration::from_millis(300))
                    .await;
            }
            this.update(cx, |this, cx| {
                match made {
                    Ok(path) => {
                        this.sharing.video = Video::Made(path.clone());
                        this.use_video(&path, cx);
                    }
                    Err(e) => {
                        super::log(&format!("can't make the video: {e}"));
                        this.sharing.video = Video::Failed;
                    }
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
        cx.notify();
    }

    fn use_video(&mut self, path: &std::path::Path, cx: &mut Context<Self>) {
        cx.notify();
        let Some(wanted) = self.sharing.wanted.take() else {
            return;
        };
        let mut file = path.to_path_buf();
        if wanted == For::Save || super::COPIES_FROM_DOWNLOADS {
            file = match self.in_downloads(path) {
                Ok(saved) => saved,
                Err(e) => {
                    super::log(&format!("can't save the video: {e}"));
                    self.sharing.video = Video::Failed;
                    self.sharing.wanted = Some(wanted);
                    return;
                }
            };
        }
        match wanted {
            For::Copy => {
                super::copy_file(&file, cx);
                self.say_done(Done::CopiedVideo, cx);
            }
            For::Post => {
                super::copy_file(&file, cx);
                self.open_post(cx);
                self.say_done(Done::Posted, cx);
            }
            For::Save => {}
        }
    }

    /// The video in Downloads, put there once.
    fn in_downloads(&mut self, film: &std::path::Path) -> std::io::Result<PathBuf> {
        if let Some(saved) = self.sharing.saved.as_ref().filter(|p| p.exists()) {
            return Ok(saved.clone());
        }
        let saved = super::save_to_downloads(film)?;
        self.sharing.saved = Some(saved.clone());
        Ok(saved)
    }

    /// A video button's words: what it does, or how that's going.
    fn video_words(&self, wanted: For, words: &'static str) -> &'static str {
        if self.sharing.wanted != Some(wanted) {
            return words;
        }
        match self.sharing.video {
            Video::Making => "Making the video…",
            Video::Failed => "Didn't work, try again",
            Video::No | Video::Made(_) => words,
        }
    }

    // Drawing.

    /// The next frame of the share animation, drawn off the main thread one
    /// at a time: a slow machine shows fewer rather than falling behind.
    fn next_share_frame(&mut self, still: bool, cx: &mut Context<Self>) {
        if self.sharing.drawing {
            return;
        }
        let (Some(artist), Some(share)) = (self.sharing.artist.clone(), &self.sharing.share) else {
            return;
        };
        let t = if still {
            self.held_at.unwrap_or(share.still_at())
        } else {
            self.seconds(Instant::now()) % share.length
        };
        if still && self.sharing.drawn_at == Some(t) {
            return;
        }
        self.sharing.drawing = true;
        self.sharing.drawn_at = Some(t);
        let drawn = cx
            .background_executor()
            .spawn(async move { artist.for_window(t) });
        cx.spawn(async move |this, cx| {
            let frame = drawn.await;
            this.update(cx, |this, cx| {
                this.sharing.drawing = false;
                if this.page != Page::Share {
                    return;
                }
                let old = this.sharing.front.replace(frame);
                if let Some(older) = std::mem::replace(&mut this.sharing.before, old) {
                    cx.drop_image(older, None);
                }
                cx.notify();
            })
            .ok();
        })
        .detach();
    }

    fn render_share(&mut self, viewport: Size<Pixels>, cx: &mut Context<Self>) -> AnyElement {
        let still = cx.reduce_motion() || self.held_at.is_some();
        self.next_share_frame(still, cx);
        let (w, h) = (f32::from(viewport.width), f32::from(viewport.height));
        let k = ((w - 100.) / SHARE.0)
            .min((h - 170.) / SHARE.1)
            .clamp(0.3, 1.3);
        let picture = div()
            .w(px(SHARE.0 * k))
            .h(px(SHARE.1 * k))
            .rounded(px(12.))
            .bg(rgb(0x0f2214))
            .overflow_hidden()
            .children(self.sharing.front.clone().map(|frame| {
                canvas(
                    |_, _, _| {},
                    move |bounds, _, window, _| {
                        window
                            .paint_image(bounds, bounds, Corners::all(px(12.)), frame, 0, false)
                            .ok();
                    },
                )
                .size_full()
            }));
        let done = self.sharing.done;
        let copy_video = match done {
            Some(Done::CopiedVideo) => "Copied",
            _ => self.video_words(For::Copy, "Copy video"),
        };
        let save = match self.sharing.saved {
            Some(_) => ("Show in Downloads", "Show the video in its folder"),
            None => (
                self.video_words(For::Save, "Save video"),
                "Save the video in Downloads",
            ),
        };
        let post = match done {
            Some(Done::Posted) => "Copied, paste it in",
            _ => self.video_words(For::Post, "Post on X"),
        };
        let buttons = h_flex()
            .justify_center()
            .gap(px(10.))
            .child(
                button(
                    "quilt-copy-video",
                    copy_video,
                    if super::COPIES_FROM_DOWNLOADS {
                        "Save the video in Downloads and copy it, to paste into a post or a message"
                    } else {
                        "Copy the video, to paste into a post or a message"
                    },
                    true,
                )
                .on_click(cx.listener(|this, _, _, cx| this.with_video(For::Copy, cx))),
            )
            .child(
                button(
                    "quilt-copy",
                    if done == Some(Done::CopiedPicture) {
                        "Copied"
                    } else {
                        "Copy picture"
                    },
                    "Copy the finished picture",
                    false,
                )
                .on_click(cx.listener(|this, _, _, cx| this.copy_picture(cx))),
            )
            .child(
                button("quilt-save", save.0, save.1, false)
                    .on_click(cx.listener(|this, _, _, cx| this.save(cx))),
            )
            .child(
                button(
                    "quilt-post",
                    post,
                    "Copy the video and open a post to paste it into",
                    false,
                )
                .on_click(cx.listener(|this, _, _, cx| this.with_video(For::Post, cx))),
            );
        v_flex()
            .id("quilt-share")
            .occlude()
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .p(px(20.))
            .gap(px(16.))
            .rounded(px(18.))
            .bg(rgb(0x262628))
            .border_1()
            .border_color(rgb(0x414145))
            .shadow_lg()
            .child(picture)
            .child(buttons)
            .into_any_element()
    }

    /// Moves a party on: marks its square seen as the thread pulls tight, has
    /// the next one waiting drawn, and drops that in when it's time.
    fn move_on(&mut self, now: Instant, still: bool, cx: &mut Context<Self>) {
        let Page::Celebration(new) = self.page else {
            return;
        };
        let t = self.seconds(now);
        if self.up.is_none() || (!still && t < beat::TIGHT) {
            return;
        }
        if !self.pulled {
            self.pulled = true;
            self.played[new] = true;
            self.tell_seen(new, cx);
        }
        let Some(next) = self.still_waiting().first().copied() else {
            return;
        };
        if self.asked_next != Some(next) {
            self.asked_next = Some(next);
            self.draw_pictures(rules::quilt_of(next), Some(next), cx);
        }
        let due = if still { beat::NEXT_STILL } else { beat::NEXT };
        if (t >= due || self.hurried) && self.held_at.is_none() {
            self.celebrate_next(next, now, cx);
        }
    }

    /// The paper in the air: this party's, and any before it still falling.
    fn paper(&mut self, now: Instant, t: f32, place: &Place, window: Spot) -> Vec<rules::Paper> {
        let gone = rules::PAPER + 0.3;
        let since = |at: &Instant| now.saturating_duration_since(*at).as_secs_f32();
        self.bursts.retain(|(tight, _)| since(tight) < gone);
        let mut going: Vec<(f32, usize)> = self
            .bursts
            .iter()
            .map(|(tight, square)| (since(tight), *square))
            .collect();
        if let Page::Celebration(new) = self.page {
            going.push((t - beat::TIGHT, rules::on_quilt(new)));
        }
        going
            .into_iter()
            .flat_map(|(since, square)| {
                let cannons = rules::cannons(place.middle_of(square), window);
                (0u64..).zip(cannons).flat_map(move |(i, cannon)| {
                    let seed = 40 + i + square as u64 * 3;
                    rules::paper(&cannon, seed, since - cannon.delay)
                })
            })
            .collect()
    }

    /// Lifts the square with the tag on and lets the last one down. Whether any
    /// is still moving.
    fn lift(&mut self, now: Instant, still: bool) -> bool {
        let since = now.duration_since(self.last_frame).as_secs_f32().min(0.1);
        let mut moving = false;
        let tagged = rules::on_quilt(self.tagged());
        for (i, up) in self.lifted.iter_mut().enumerate() {
            let to = if tagged == i { 1. } else { 0. };
            let left = to - *up;
            if left.abs() < 0.004 || still {
                *up = to;
            } else {
                *up += left * (1. - (-since * 16.).exp());
                moving = true;
            }
        }
        moving
    }

    /// The quilt with its words beside it.
    fn render_quilt(
        &mut self,
        now: Instant,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> AnyElement {
        let still = cx.reduce_motion();
        self.move_on(now, still, cx);
        let viewport = window.viewport_size();
        let (w, h) = (f32::from(viewport.width), f32::from(viewport.height));
        let party = Place::beside_words(w, h);
        let place = self.place(now, still, (w, h));
        let k = place.k;
        let mut t = self.seconds(now);
        let paper = if still {
            Vec::new()
        } else {
            self.paper(now, t, &party, (w, h))
        };
        let mut moving = !paper.is_empty();
        let sewn = self.quilt.sewn_on(self.which, &self.played);
        let (words, patches, camera, fluff) = match self.page {
            Page::Celebration(new) => {
                if still {
                    t = t.max(beat::END);
                }
                let last = self.still_waiting().is_empty();
                moving |= (!still && t < beat::TIGHT + 0.3 + rules::PAPER) || !last;
                let at = rules::on_quilt(new);
                (
                    (t >= beat::TIGHT).then(|| self.celebration_words(new, t, k, last, cx)),
                    rules::celebration(t, at, &sewn),
                    rules::camera(t, at),
                    if still {
                        Vec::new()
                    } else {
                        rules::fluff(t, at)
                    },
                )
            }
            _ => {
                moving |= self.lift(now, still);
                moving |= !still && t < 0.8;
                // It comes in once there's a quilt for it to hang from.
                moving |= self.up.is_some() && self.move_tag(now, still);
                (
                    None,
                    rules::hanging(&sewn, &self.lifted),
                    Camera::STILL,
                    Vec::new(),
                )
            }
        };
        self.last_frame = now;
        if moving && self.held_at.is_none() {
            window.request_animation_frame();
        }
        let Some(up) = &self.up else {
            return div().into_any_element();
        };
        // The other quilt goes out to one side as this one comes in from the
        // other: the second from the right.
        let turning = self
            .turned
            .filter(|_| !still)
            .map(|at| rules::turning(now.duration_since(at).as_secs_f32()));
        let (on, off) = turning.unwrap_or((1., 0.));
        let side = if self.which > 0 { k } else { -k };
        let stage = |across: f32, camera: Camera| Stage {
            middle: point(place.middle.x + px(across), place.middle.y),
            square: place.square,
            camera,
        };
        let going = self.other.as_ref().filter(|_| on < 1.).map(|other| {
            let sewn = self.quilt.sewn_on(other.quilt, &self.played);
            let patches = rules::hanging(&sewn, &[0.; SQUARES]);
            let across = (off - 70.) * side;
            drawing(
                stage(across, Camera::STILL),
                other,
                patches,
                self.bars(other.quilt),
                Vec::new(),
                t,
                1. - on,
            )
        });
        let hanging = self.page == Page::Hanging;
        let quilt = drawing(
            stage(off * side, camera),
            up,
            patches,
            hanging.then(|| self.bars(self.which)).flatten(),
            fluff,
            t,
            camera.opacity * on,
        );
        div()
            .absolute()
            .top_0()
            .left_0()
            .size_full()
            .children(going)
            // Comes up out of the dark as it opens.
            .child(quilt)
            .when(hanging, |s| {
                s.child(self.pointing(&place, cx))
                    .child(self.header(t, &place, cx))
                    .children(self.tag(now, still, &place))
            })
            .children(words.map(|words| {
                // Held in the middle of the quilt's height.
                div()
                    .absolute()
                    .left(px(place.left + (QUILT + GAP) * k))
                    .top(px(place.top))
                    .w(px(SIDE * k))
                    .h(px(QUILT * k))
                    .flex()
                    .flex_col()
                    .justify_center()
                    .text_color(rgb(WHITE))
                    .child(words)
            }))
            .child(
                canvas(
                    |_, _, _| {},
                    move |_, _, window, _| paint::paper(&paper, window),
                )
                .absolute()
                .top_0()
                .left_0()
                .size_full(),
            )
            .into_any_element()
    }

    /// Where the quilt is: beside the words at a party, in the middle of the
    /// page as it hangs, and on its way there in between.
    fn place(&mut self, now: Instant, still: bool, (w, h): Spot) -> Place {
        let beside = Place::beside_words(w, h);
        if self.page != Page::Hanging {
            return beside;
        }
        let hung = Place::hung(w, h);
        let gone = self
            .gliding
            .filter(|_| !still)
            .map_or(1., |at| rules::glide(now.duration_since(at).as_secs_f32()));
        beside.on_the_way_to(&hung, gone)
    }

    /// How far along each of a quilt's squares is.
    fn bars(&self, quilt: usize) -> Bars {
        Some(std::array::from_fn(|place| {
            let progress = self.quilt.squares[quilt * SQUARES + place].progress;
            progress.filter(|p| p.of > 0).map(|p| p.part())
        }))
    }

    /// Takes the pointer over the quilt, for the square it's on. The binding's
    /// part of it, so a click there doesn't close the page.
    fn pointing(&self, place: &Place, cx: &mut Context<Self>) -> impl IntoElement {
        let (left, top, square) = (place.left, place.top, place.square);
        let edge = EDGE * place.k;
        div()
            .id("quilt-squares")
            .absolute()
            .left(px(left - edge))
            .top(px(top - edge))
            .size(px(square * rules::SIDE as f32 + 2. * edge))
            .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
            .on_mouse_move(cx.listener(move |this, e: &MouseMoveEvent, _, cx| {
                let col = (f32::from(e.position.x) - left) / square;
                let row = (f32::from(e.position.y) - top) / square;
                let side = 0. ..rules::SIDE as f32;
                let on = (side.contains(&col) && side.contains(&row))
                    .then(|| row as usize * rules::SIDE + col as usize);
                if let Some(on) = on {
                    this.point_at(on, cx);
                }
            }))
    }

    /// Which place on the quilt that's up is pointed at. It keeps the tag once
    /// the pointer's gone.
    pub(crate) fn point_at(&mut self, place: usize, cx: &mut Context<Self>) {
        if self.pointed != Some(place) {
            self.pointed = Some(place);
            self.last_frame = Instant::now();
            cx.notify();
        }
    }

    /// The square with the tag on: the last pointed at, or to start with the
    /// closest to done.
    fn tagged(&self) -> usize {
        match self.pointed {
            Some(place) => self.which * SQUARES + place,
            None => self.quilt.closest_to_done(self.which),
        }
    }

    #[cfg(feature = "automation")]
    pub(crate) fn dump(&self) -> serde_json::Value {
        let page = match self.page {
            Page::Celebration(_) => "celebration",
            Page::Hanging => "hanging",
            Page::Share => "share",
        };
        serde_json::json!({
            "page": page,
            "celebrating": self.celebrated.map(|i| rules::DESIGNS[i].id),
            "drawn": self.up.is_some(),
            "sewn": self.pulled,
            "quilt": self.which + 1,
            "earned": self.quilt.earned_on(self.which),
            "waiting": self.still_waiting().len(),
            "tag": self.tag.as_ref().map(|tag| rules::DESIGNS[tag.square].name),
            "shareFrame": self.sharing.front.is_some(),
            "saved": self.sharing.saved.as_ref().map(|p| p.to_string_lossy().into_owned()),
        })
    }
}

impl Render for QuiltView {
    fn render(&mut self, window: &mut Window, cx: &mut Context<Self>) -> impl IntoElement {
        let now = Instant::now();
        let viewport = window.viewport_size();
        let body = if self.page == Page::Share {
            div()
                .size_full()
                .flex()
                .items_center()
                .justify_center()
                .child(self.render_share(viewport, cx))
                .into_any_element()
        } else {
            self.render_quilt(now, window, cx)
        };
        let close = tipped(
            div()
                .id("quilt-close")
                .size(px(30.))
                .flex()
                .items_center()
                .justify_center()
                .rounded(px(8.))
                .cursor_pointer()
                .hover(|s| s.bg(white().opacity(0.1)))
                .on_mouse_down(MouseButton::Left, |_, _, cx| cx.stop_propagation())
                .child(
                    icons::symbol("xmark")
                        .with_size(px(14.))
                        .text_color(rgb(MUTED)),
                ),
            "Close the quilt",
        )
        .on_click(cx.listener(|this, _, _, cx| this.close(cx)));
        div()
            .id("quilt")
            .absolute()
            .top_0()
            .left_0()
            .w(viewport.width)
            .h(viewport.height)
            .bg(rgba(0x080909f6))
            .occlude()
            .track_focus(&self.focus)
            .key_context("Quilt")
            .on_key_down(cx.listener(|this, e: &KeyDownEvent, _, cx| {
                if e.keystroke.key == "escape" {
                    cx.stop_propagation();
                    this.close(cx);
                }
            }))
            .on_mouse_down(
                MouseButton::Left,
                cx.listener(|this, _: &MouseDownEvent, _, cx| {
                    cx.stop_propagation();
                    this.click_behind(cx);
                }),
            )
            .child(body)
            .child(div().absolute().top(px(16.)).right(px(16.)).child(close))
    }
}

/// Where the quilt is in the window.
#[derive(Clone, Copy)]
struct Place {
    left: f32,
    top: f32,
    /// How many points a square is.
    square: f32,
    middle: Point<Pixels>,
    /// The mockup's window's points, in this one's.
    k: f32,
}

impl Place {
    /// With a party's words to its right.
    fn beside_words(w: f32, h: f32) -> Self {
        let across = QUILT + GAP + SIDE;
        let k = ((w - 90.) / across)
            .min((h - 120.) / QUILT)
            .clamp(0.3, 1.35);
        Place::at((w - across * k) / 2., (h - QUILT * k) / 2., k)
    }

    /// In the middle, with its header over it and room for a tag either side.
    fn hung(w: f32, h: f32) -> Self {
        let across = QUILT + 2. * (EDGE + hanging::REACH);
        let tall = QUILT + 2. * EDGE + hanging::HEADER;
        let k = ((w - 40.) / across).min((h - 60.) / tall).clamp(0.3, 1.45);
        let top = (h - tall * k) / 2. + (hanging::HEADER + EDGE) * k;
        Place::at((w - QUILT * k) / 2., top, k)
    }

    fn at(left: f32, top: f32, k: f32) -> Self {
        Place {
            left,
            top,
            square: QUILT * k / rules::SIDE as f32,
            middle: point(px(left + QUILT * k / 2.), px(top + QUILT * k / 2.)),
            k,
        }
    }

    fn on_the_way_to(&self, to: &Place, gone: f32) -> Self {
        let mix = |a: f32, b: f32| a + (b - a) * gone;
        Place::at(
            mix(self.left, to.left),
            mix(self.top, to.top),
            mix(self.k, to.k),
        )
    }

    fn middle_of(&self, square: usize) -> Spot {
        let (col, row) = rules::place(square);
        (
            self.left + (col + 0.5) * self.square,
            self.top + (row + 0.5) * self.square,
        )
    }
}

/// One quilt, over the whole page.
fn drawing(
    stage: Stage,
    drawn: &Pictures,
    patches: Vec<Patch>,
    bars: Bars,
    fluff: Vec<Fluff>,
    t: f32,
    opacity: f32,
) -> Div {
    let sprites = drawn.sprites.clone();
    div()
        .absolute()
        .top_0()
        .left_0()
        .size_full()
        .opacity(opacity)
        .child(
            canvas(
                |_, _, _| {},
                move |_, _, window, _| {
                    paint::quilt(&stage, &sprites, &patches, bars, t, window);
                    paint::fluff(&stage, &fluff, window);
                },
            )
            .size_full(),
        )
}
