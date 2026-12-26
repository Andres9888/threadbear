// The bears of a running council (council_bar.rs has the rest of it), drawn:
// a picture each, sitting behind the message box, and what they do to each
// other while they argue. Which picture and where at each moment is
// threadbear_core::council_bar's; how they look and move, on every app, is
// docs/council-design/bears/README.md.
//
// A council can run for an hour, and drawing the message box again each turn
// lays the whole thread out with it, so the window's layer turns them, as it
// does the sidebar's arcs (spinner.rs).
use crate::style;
use gpui_kit::*;
use std::cell::RefCell;
use std::collections::HashMap;
use std::sync::{Arc, OnceLock};
use std::time::Instant;
use threadbear_core::council_bar::{self as rules, Bear, Moved, Picture, Plane, Pose};

/// A picture's width over its height, and its width in pixels.
const SHAPE: f32 = 240. / 236.;
const PICTURE_WIDTH: u32 = 240;
/// How far a bear's feet go under the box's edge, so nothing shows between.
const TUCK: f32 = 1.5;
/// With less of the box than this each, in points, names go over their heads
/// (README.md, "Narrow").
pub(crate) const WIDE_SEAT: f32 = 180.;
/// Under this many points of box, the stages and the buttons take a row each,
/// and the bears with names over their heads are smaller.
pub(crate) const WIDE_STRIP: f32 = 560.;

/// A bear's width, in points: `count` of them in a row, in a box this wide.
pub(crate) fn bear_width(box_width: f32, count: usize) -> f32 {
    if box_width < WIDE_SEAT * count as f32 {
        if box_width < WIDE_STRIP {
            76.
        } else {
            96.
        }
    } else if count <= 3 {
        112.
    } else {
        104.
    }
}

/// The row as it's drawn, until the council moves on.
#[derive(Clone, Debug, PartialEq)]
pub(crate) struct Bears {
    /// Each bear, what it's doing, and when it began to (None: it was
    /// already, when the row first showed).
    pub(crate) row: Vec<(Bear, Pose, Option<Instant>)>,
    pub(crate) wide: bool,
    /// Each bear's width in points (`bear_width`).
    pub(crate) width: f32,
    /// The folder's action chips, on the box's edge in front of the bears.
    pub(crate) chips: Option<Bounds<Pixels>>,
}

impl Bears {
    /// Draws the row standing on the foot of `bounds`, a column each.
    pub(crate) fn paint(&self, bounds: Bounds<Pixels>, moving: bool, window: &mut Window) {
        static START: OnceLock<Instant> = OnceLock::new();
        let now = Instant::now();
        let t = moving.then(|| now.duration_since(*START.get_or_init(|| now)).as_secs_f32());
        let scene = if let Some(t) = t {
            let row: Vec<_> = self
                .row
                .iter()
                .map(|(_, pose, began)| {
                    let since = began.map(|at| now.duration_since(at).as_secs_f32());
                    (*pose, since)
                })
                .collect();
            rules::scene(&row, t)
        } else {
            rules::still(
                &self
                    .row
                    .iter()
                    .map(|(_, pose, _)| *pose)
                    .collect::<Vec<_>>(),
            )
        };
        let Some(chips) = self.chips else {
            return self.paint_scene(bounds, &scene, t, window);
        };
        // The chips are drawn already, and this may be a layer over them: so
        // all but where they are, in two parts, over them and past their end.
        let mask = window.content_mask().bounds;
        let over = Bounds::from_corners(mask.origin, point(mask.right(), chips.top()));
        let past = Bounds::from_corners(point(chips.right(), chips.top()), mask.bottom_right());
        for part in [over, past] {
            window.with_content_mask(Some(ContentMask { bounds: part }), |window| {
                self.paint_scene(bounds, &scene, t, window)
            });
        }
    }

    /// `t`: seconds on the clock the z's go by, None while nothing moves.
    fn paint_scene(
        &self,
        bounds: Bounds<Pixels>,
        scene: &rules::Scene,
        t: Option<f32>,
        window: &mut Window,
    ) {
        let zoom = style::zoom_scale();
        let places = self.places(bounds);
        for (((bear, pose, _), moved), place) in self.row.iter().zip(&scene.bears).zip(&places) {
            let at = Bounds {
                origin: place.origin + point(px(moved.dx * zoom), px(moved.dy * zoom)),
                size: place.size,
            };
            paint_bear(*bear, moved, at, window);
            if let Some(t) = t.filter(|_| *pose == Pose::Asleep) {
                paint_snores(at, t, zoom, window);
            }
        }
        if let Some(place) = scene
            .talking
            // The chips push the names up to where it would be.
            .filter(|_| self.wide && self.chips.is_none())
            .and_then(|i| places.get(i))
        {
            paint_bubble(*place, zoom, window);
        }
        if let Some(plane) = scene.plane {
            if let (Some(from), Some(to)) = (places.get(plane.from), places.get(plane.to)) {
                paint_plane(*from, *to, plane, zoom, window);
            }
        }
    }

    /// Where each bear sits.
    fn places(&self, bounds: Bounds<Pixels>) -> Vec<Bounds<Pixels>> {
        let count = self.row.len();
        let column = f32::from(bounds.size.width) / count.max(1) as f32;
        let width = (self.width * style::zoom_scale()).min(column);
        let height = width / SHAPE;
        let inset = if self.wide { 0. } else { (column - width) / 2. };
        (0..count)
            .map(|i| Bounds {
                origin: point(
                    bounds.left() + px(column * i as f32 + inset),
                    bounds.bottom() - px(height - TUCK),
                ),
                size: size(px(width), px(height)),
            })
            .collect()
    }
}

macro_rules! pictures {
    ($bear:literal, $picture:expr) => {
        match $picture {
            Picture::Writing => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_writing.webp"
            ))[..],
            Picture::Sitting => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_sitting.webp"
            ))[..],
            Picture::Talking => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_talking.webp"
            ))[..],
            Picture::Holding => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_holding.webp"
            ))[..],
            Picture::Measuring => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_measuring.webp"
            ))[..],
            Picture::Judging => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_judging.webp"
            ))[..],
            Picture::Asleep => &include_bytes!(concat!(
                "../../../shared/art/council/council_",
                $bear,
                "_asleep.webp"
            ))[..],
        }
    };
}

fn file(bear: Bear, picture: Picture) -> &'static [u8] {
    match bear {
        Bear::Claude => pictures!("claude", picture),
        Bear::Codex => pictures!("codex", picture),
        Bear::Grok => pictures!("grok", picture),
        Bear::Gemini => pictures!("gemini", picture),
        Bear::OpenCode => pictures!("opencode", picture),
        Bear::Plain => pictures!("plain", picture),
    }
}

thread_local! {
    /// The pictures drawn so far, at the width in pixels they were made for.
    static DRAWN: RefCell<HashMap<(Bear, Picture), (u32, Arc<RenderImage>)>> = RefCell::default();
}

/// A bear's picture, made small here: the graphics card's own shrinking
/// leaves the outlines jagged.
fn picture(
    bear: Bear,
    picture: Picture,
    width: u32,
    window: &mut Window,
) -> Option<Arc<RenderImage>> {
    let width = width.clamp(1, PICTURE_WIDTH);
    let kept = DRAWN.with_borrow(|d| d.get(&(bear, picture)).cloned());
    if let Some((_, image)) = kept.as_ref().filter(|(at, _)| *at == width) {
        return Some(image.clone());
    }
    let full = image::load_from_memory(file(bear, picture))
        .ok()?
        .to_rgba8();
    let height = (width as f32 / SHAPE).round() as u32;
    let filter = image::imageops::FilterType::Lanczos3;
    let mut small = image::imageops::resize(&full, width, height, filter);
    // The renderer's order is blue first.
    for pixel in small.pixels_mut() {
        pixel.0.swap(0, 2);
    }
    let made = Arc::new(RenderImage::new(vec![image::Frame::new(small)]));
    DRAWN.with_borrow_mut(|d| d.insert((bear, picture), (width, made.clone())));
    // The one from before a zoom, or for a screen of another density.
    if let Some((_, old)) = kept {
        window.drop_image(old).ok();
    }
    Some(made)
}

fn paint_bear(bear: Bear, moved: &Moved, at: Bounds<Pixels>, window: &mut Window) {
    let width = (f32::from(at.size.width) * window.scale_factor()).round() as u32;
    if let Some(image) = picture(bear, moved.picture, width, window) {
        // It only fails when the atlas has no room, and the frame goes without.
        window
            .paint_image(at, at, Corners::default(), image, 0, false)
            .ok();
    }
}

const INK: u32 = 0x2B2620;
const PAPER: u32 = 0xFFFDF4;

fn line(points: &[Point<Pixels>], closed: bool, width: f32, color: Hsla, window: &mut Window) {
    let Some((first, rest)) = points.split_first() else {
        return;
    };
    let mut path = PathBuilder::stroke(px(width));
    path.move_to(*first);
    for at in rest {
        path.line_to(*at);
    }
    if closed {
        path.close();
    }
    if let Ok(path) = path.build() {
        window.paint_path(path, color);
    }
}

fn shape(points: &[Point<Pixels>], color: Hsla, window: &mut Window) {
    let Some((first, rest)) = points.split_first() else {
        return;
    };
    let mut path = PathBuilder::fill();
    path.move_to(*first);
    for at in rest {
        path.line_to(*at);
    }
    path.close();
    if let Ok(path) = path.build() {
        window.paint_path(path, color);
    }
}

fn paint_snores(bear: Bounds<Pixels>, t: f32, zoom: f32, window: &mut Window) {
    let ear = bear.origin + point(bear.size.width * 0.78, bear.size.height * 0.16);
    for z in rules::snores(t) {
        let at = |x: f32, y: f32| {
            ear + point(
                px((z.dx + x * z.size) * zoom),
                px((z.dy + y * z.size) * zoom),
            )
        };
        let color = Hsla::from(rgb(0x9AA6BD)).opacity(z.opacity);
        let points = [at(0., 0.), at(1., 0.), at(0., 1.), at(1., 1.)];
        line(&points, false, 1.8 * zoom, color, window);
    }
}

/// A speech bubble by the bear's ear, with lines for words.
fn paint_bubble(bear: Bounds<Pixels>, zoom: f32, window: &mut Window) {
    let z = |n: f32| px(n * zoom);
    let paper = Hsla::from(rgb(0xF6EFDC));
    let at = bear.origin + point(bear.size.width * 0.76, z(-6.));
    let body = Bounds {
        origin: at,
        size: size(z(52.), z(31.)),
    };
    window.paint_quad(fill(body, paper).corner_radii(z(10.)));
    let foot = body.bottom() - z(1.);
    let tail = [
        point(at.x + z(12.), foot),
        point(at.x + z(24.), foot),
        point(at.x + z(12.), foot + z(8.)),
    ];
    shape(&tail, paper, window);
    for (i, long) in [28., 34., 18.].into_iter().enumerate() {
        let words = Bounds {
            origin: at + point(z(9.), z(8. + 6. * i as f32)),
            size: size(z(long), z(3.)),
        };
        window.paint_quad(fill(words, Hsla::from(rgb(0x8D8268))).corner_radii(z(1.5)));
    }
}

/// A folded paper plane on its way from one bear's side to another's face.
fn paint_plane(
    from: Bounds<Pixels>,
    to: Bounds<Pixels>,
    plane: Plane,
    zoom: f32,
    window: &mut Window,
) {
    let right = to.left() > from.left();
    let side = if right { 0.8 } else { 0.2 };
    let start = from.origin + point(from.size.width * side, from.size.height * 0.5);
    let end = to.origin + point(to.size.width * 0.5, to.size.height * 0.42);
    let middle = point(
        start.x + (end.x - start.x) * plane.along,
        start.y + (end.y - start.y) * plane.along - px(plane.lift * zoom),
    );
    let (sin, cos) = plane.turn.to_radians().sin_cos();
    // Drawn in a 26 by 20 box flying right, turned about its middle, and
    // mirrored for one flying left.
    let at = |(x, y): (f32, f32)| {
        let (x, y) = ((x - 13.) * zoom, (y - 10.) * zoom);
        let across = x * cos - y * sin;
        let across = if right { across } else { -across };
        point(middle.x + px(across), middle.y + px(x * sin + y * cos))
    };
    let ink = Hsla::from(rgb(INK));
    let wing = [(1., 9.), (25., 1.), (17., 19.), (11., 13.)].map(at);
    let fold = [(25., 1.), (11., 13.), (11., 18.), (14., 15.)].map(at);
    shape(&wing, Hsla::from(rgb(PAPER)), window);
    line(&wing, true, 1.5 * zoom, ink, window);
    shape(&fold, Hsla::from(rgb(0xD9D2BD)), window);
    line(&fold, true, 1.5 * zoom, ink, window);
}

#[cfg(test)]
mod tests {
    // By name: gpui_kit's own `test` macro would come with a glob.
    use super::{bear_width, file, Bear, Picture};

    #[test]
    fn bears_with_names_over_them_are_smaller_in_a_small_box() {
        assert_eq!([bear_width(600., 3), bear_width(760., 4)], [112., 104.]);
        assert_eq!([bear_width(600., 4), bear_width(450., 3)], [96., 76.]);
    }

    #[test]
    fn every_picture_reads_at_the_size_the_layout_counts_on() {
        for bear in [
            Bear::Claude,
            Bear::Codex,
            Bear::Grok,
            Bear::Gemini,
            Bear::OpenCode,
            Bear::Plain,
        ] {
            for picture in [
                Picture::Writing,
                Picture::Sitting,
                Picture::Talking,
                Picture::Holding,
                Picture::Measuring,
                Picture::Judging,
                Picture::Asleep,
            ] {
                let read = image::load_from_memory(file(bear, picture)).unwrap();
                assert_eq!(
                    (read.width(), read.height()),
                    (240, 236),
                    "{bear:?} {picture:?}"
                );
            }
        }
    }
}
