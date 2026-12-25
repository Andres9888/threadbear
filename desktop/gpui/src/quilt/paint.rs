// The quilt painted in the window: art.rs's pictures placed by core's
// quilt.rs, with the stitches going in, the needle, the fluff and the paper
// drawn as shapes on top.
use super::art::{self, Sprites, BINDING, TURNED_WIDTH};
use gpui_kit::*;
use threadbear_core::quilt::{self as rules, Camera, Fluff, Paper, Patch, Spot};

/// Where the quilt is: the middle of its place in the window, how many points
/// a square is, and the view of it.
#[derive(Clone, Copy)]
pub(super) struct Stage {
    pub(super) middle: Point<Pixels>,
    pub(super) square: f32,
    pub(super) camera: Camera,
}

impl Stage {
    fn unit(&self) -> f32 {
        self.square * self.camera.scale
    }

    fn spot(&self, at: Spot) -> Point<Pixels> {
        let (x, y) = self.camera.place(at);
        point(
            self.middle.x + px(x * self.square),
            self.middle.y + px(y * self.square),
        )
    }

    /// A box this big (in squares) with its middle at a spot.
    fn around(&self, at: Spot, (w, h): Spot) -> Bounds<Pixels> {
        let middle = self.spot(at);
        let (w, h) = (w * self.unit(), h * self.unit());
        Bounds {
            origin: point(middle.x - px(w / 2.), middle.y - px(h / 2.)),
            size: size(px(w), px(h)),
        }
    }
}

fn hsl(rgb_hex: u32, opacity: f32) -> Hsla {
    Hsla::from(rgb(rgb_hex)).opacity(opacity)
}

fn picture(bounds: Bounds<Pixels>, image: &std::sync::Arc<RenderImage>, window: &mut Window) {
    // It only fails when the atlas has no room, and the frame goes without.
    window
        .paint_image(bounds, bounds, Corners::default(), image.clone(), 0, false)
        .ok();
}

fn shadow(bounds: Bounds<Pixels>, radius: f32, down: f32, blur: f32, dark: f32, w: &mut Window) {
    let shadow = BoxShadow::new(px(0.), px(down), hsla(0., 0., 0., dark)).blur_radius(px(blur));
    w.paint_drop_shadows(bounds, Corners::all(px(radius)), &[shadow]);
}

/// How far along each square is, 0 to 1, for a bar along its foot. None for a
/// party, which has no bars and no square with the tag on.
pub(super) type Bars = Option<[Option<f32>; rules::SQUARES]>;

pub(super) fn quilt(
    stage: &Stage,
    sprites: &Sprites,
    patches: &[Patch],
    bars: Bars,
    t: f32,
    window: &mut Window,
) {
    let across = rules::SIDE as f32 + 2. * BINDING;
    let half = rules::SIDE as f32 / 2.;
    let u = stage.unit();
    let backing = stage.around((half, half), (across, across));
    shadow(backing, BINDING * u * 1.1, 0.17 * u, 0.43 * u, 0.75, window);
    // Not in a layer: GPUI draws a layer's pictures after its shapes,
    // whatever order they came in.
    picture(backing, &sprites.backing, window);
    for patch in patches {
        one(stage, sprites, patch, t, window);
        if let Some(bars) = &bars {
            hung(stage, patch, bars[patch.square], window);
        }
    }
}

/// What a square has only as the quilt hangs: its bar, and a gold edge while
/// the tag's on it.
fn hung(stage: &Stage, patch: &Patch, bar: Option<f32>, window: &mut Window) {
    let bounds = stage.around(patch.at, patch.size);
    let u = f32::from(bounds.size.width);
    let lift = patch.height / rules::LIFT;
    if lift > 0.02 {
        window.paint_quad(quad(
            bounds,
            px(0.035 * u),
            gpui_kit::transparent_black(),
            px((0.013 * u).max(1.5)),
            hsl(art::THREAD, lift),
            BorderStyle::Solid,
        ));
    }
    let Some(part) = bar.filter(|_| patch.grey) else {
        return;
    };
    let (left, tall) = (0.09 * u, (0.028 * u).max(3.));
    let track = Bounds {
        origin: point(
            bounds.origin.x + px(left),
            bounds.bottom() - px(0.085 * u + tall),
        ),
        size: size(px(u - 2. * left), px(tall)),
    };
    window.paint_quad(fill(track, hsl(0, 0.78)).corner_radii(px(tall / 2.)));
    let mut done = track;
    done.size.width = (track.size.width * part).max(px(tall));
    window.paint_quad(fill(done, hsl(0x32d74b, 1.)).corner_radii(px(tall / 2.)));
}

/// The thread a tag hangs by, from its hole to its square, and the hole.
pub(super) fn tag_thread(
    from: Point<Pixels>,
    to: Point<Pixels>,
    sag: f32,
    thick: f32,
    opacity: f32,
    window: &mut Window,
) {
    let strand = |down: f32, thick: f32, dashes: &[Pixels]| {
        let drop = |at: Point<Pixels>, by: f32| point(at.x, at.y + px(by));
        let across = (to.x - from.x) * 0.35;
        // A curve's middle is three quarters of the way to its handles.
        let sag = sag / 0.75 + down;
        let mut path = PathBuilder::stroke(px(thick));
        if !dashes.is_empty() {
            path = path.dash_array(dashes);
        }
        path.move_to(drop(from, down));
        path.cubic_bezier_to(
            drop(to, down),
            point(from.x + across, from.y + px(sag)),
            point(to.x - across, to.y + px(sag)),
        );
        path.build().ok()
    };
    let twist = [px(thick * 2.6), px(thick * 1.1)];
    let round = |at: Point<Pixels>, r: Pixels| Bounds {
        origin: point(at.x - r, at.y - r),
        size: size(r * 2., r * 2.),
    };
    // A layer's shapes are drawn before its paths, so the thread goes in on
    let hole = px(thick * 2.7);
    window.paint_quad(quad(
        round(from, hole),
        hole,
        hsl(0x121313, opacity),
        px(thick * 0.8),
        hsl(0xa8894f, opacity),
        BorderStyle::Solid,
    ));
    window.paint_layer(everywhere(window), |window| {
        for (path, colour) in [
            (strand(thick * 1.3, thick * 1.2, &[]), hsl(0, 0.3)),
            (strand(0., thick, &[]), hsl(0xb98a24, 1.)),
            (strand(0., thick * 0.8, &twist), hsl(art::THREAD, 1.)),
        ] {
            if let Some(path) = path {
                window.paint_path(path, colour.opacity(opacity));
            }
        }
        for end in [from, to] {
            let r = px(thick * 1.3);
            window.paint_quad(fill(round(end, r), hsl(art::THREAD, opacity)).corner_radii(r));
        }
    });
}

fn everywhere(window: &Window) -> Bounds<Pixels> {
    Bounds {
        origin: Point::default(),
        size: window.viewport_size(),
    }
}

fn one(stage: &Stage, sprites: &Sprites, patch: &Patch, t: f32, window: &mut Window) {
    let bounds = stage.around(patch.at, patch.size);
    let u = stage.unit() * patch.size.0;
    let falling = sprites
        .falling
        .as_ref()
        .filter(|f| f.square == patch.square);
    if let Some(colour) = sprites.colours[patch.square]
        .as_ref()
        .filter(|_| patch.grey && patch.height > 0.)
    {
        // Out of the grey as it comes up.
        let lift = patch.height / rules::LIFT;
        let radius = 0.035 * u;
        shadow(bounds, radius, 0.05 * u, 0.1 * u, 0.6 * lift, window);
        picture(bounds, colour, window);
        let dark = hsl(0x202020, 0.7 * (1. - lift));
        return window.paint_quad(fill(bounds, dark).corner_radii(px(radius)));
    }
    if patch.grey {
        let place = falling.map_or(&sprites.squares[patch.square], |f| &f.place);
        return picture(bounds, place, window);
    }
    // Off the quilt and turned: its picture has its shadow in it.
    if let Some(falling) = falling.filter(|_| patch.height > 0.02) {
        let room = (patch.size.0 * TURNED_WIDTH, patch.size.1 * TURNED_WIDTH);
        return picture(
            stage.around(patch.at, room),
            falling.turned_at(patch.height),
            window,
        );
    }
    shadow(
        bounds,
        0.035 * u,
        (0.014 + patch.height * 0.24) * u,
        (0.043 + patch.height * 0.36) * u,
        0.6,
        window,
    );
    let sewing = falling.filter(|_| patch.sewn < 1.);
    picture(
        bounds,
        sewing.map_or(&sprites.squares[patch.square], |f| &f.felt),
        window,
    );
    if patch.glow > 0.01 {
        window.paint_quad(fill(bounds, hsl(0xfff4cd, patch.glow)).corner_radii(px(0.035 * u)));
    }
    if sewing.is_some() && patch.sewn > 0. {
        let shades = art::thread_colours(sprites.quilt * rules::SQUARES + patch.square);
        window.paint_layer(everywhere(window), |window| {
            stitches(
                bounds,
                &rules::stitches(patch.sewn, rules::PER_SIDE),
                shades,
                window,
            );
        });
    }
    if patch.needle {
        window.paint_layer(everywhere(window), |window| {
            needle(bounds, &rules::needle(patch.sewn, t), window);
        });
    }
}

/// Stitches run straight along an edge, so each is a rounded box.
pub(super) fn stitches(
    square: Bounds<Pixels>,
    all: &[rules::Stitch],
    shades: [u32; 2],
    window: &mut Window,
) {
    let (w, h) = (f32::from(square.size.width), f32::from(square.size.height));
    let line = |s: &rules::Stitch, thick: f32, down: f32| {
        let (x0, x1) = (s.from.0.min(s.to.0) * w, s.from.0.max(s.to.0) * w);
        let (y0, y1) = (s.from.1.min(s.to.1) * h, s.from.1.max(s.to.1) * h);
        Bounds {
            origin: point(
                square.origin.x + px(x0 - thick / 2.),
                square.origin.y + px(y0 - thick / 2. + down),
            ),
            size: size(px(x1 - x0 + thick), px(y1 - y0 + thick)),
        }
    };
    for s in all {
        let thick = s.width * w;
        let under = line(s, thick * 1.17, 0.009 * h);
        window.paint_quad(fill(under, hsl(0, 0.45)).corner_radii(px(thick)));
    }
    for s in all {
        let thick = s.width * w;
        let shade = hsl(shades[usize::from(s.dark)], 1.);
        window.paint_quad(fill(line(s, thick, 0.), shade).corner_radii(px(thick / 2.)));
    }
}

/// The note's little square: the picture, with four fat stitches a side going
/// in, as any more would be too small to see.
pub(super) fn note(
    place: Bounds<Pixels>,
    scale: f32,
    felt: &std::sync::Arc<RenderImage>,
    sewn: f32,
    shades: [u32; 2],
    window: &mut Window,
) {
    let across = place.size.width * scale;
    let bounds = Bounds {
        origin: point(
            place.center().x - across / 2.,
            place.center().y - across / 2.,
        ),
        size: size(across, across),
    };
    picture(bounds, felt, window);
    let mut all = rules::stitches(sewn, 4);
    all.iter_mut().for_each(|s| s.width *= 2.4);
    window.paint_layer(everywhere(window), |window| {
        stitches(bounds, &all, shades, window)
    });
}

fn needle(square: Bounds<Pixels>, needle: &rules::Needle, window: &mut Window) {
    let (w, h) = (f32::from(square.size.width), f32::from(square.size.height));
    let spot = |(x, y): Spot| point(square.origin.x + px(x * w), square.origin.y + px(y * h));
    let [a, b, c, d] = needle.thread;
    for (down, thick, shade) in [
        (0.03, 0.022, hsl(0, 0.38)),
        (0., 0.02, hsl(art::THREAD, 1.)),
    ] {
        let lower = |(x, y): Spot| spot((x, y + down));
        let mut path = PathBuilder::stroke(px(thick * w));
        path.move_to(lower(a));
        path.cubic_bezier_to(lower(d), lower(b), lower(c));
        if let Ok(path) = path.build() {
            window.paint_path(path, shade);
        }
    }
    for shape in needle.shapes() {
        polygon(
            shape.points.iter().map(|p| spot(*p)),
            hsl(shape.colour, shape.opacity),
            window,
        );
    }
}

fn polygon(mut points: impl Iterator<Item = Point<Pixels>>, colour: Hsla, window: &mut Window) {
    let Some(first) = points.next() else { return };
    let mut path = PathBuilder::fill();
    path.move_to(first);
    for at in points {
        path.line_to(at);
    }
    path.close();
    if let Ok(path) = path.build() {
        window.paint_path(path, colour);
    }
}

pub(super) fn fluff(stage: &Stage, bits: &[Fluff], window: &mut Window) {
    for bit in bits {
        let across = bit.radius * 2.;
        let bounds = stage.around(bit.at, (across, across));
        window.paint_quad(
            fill(bounds, hsl(bit.colour, bit.opacity)).corner_radii(bounds.size.width / 2.),
        );
    }
}

pub(super) fn paper(all: &[Paper], window: &mut Window) {
    // One layer, so all of it's drawn in one go.
    window.paint_layer(everywhere(window), |window| paint_paper(all, window));
}

fn paint_paper(all: &[Paper], window: &mut Window) {
    for bit in all {
        let (w, h) = bit.size;
        let colour = hsl(bit.colour, bit.opacity);
        if bit.round {
            let bounds = Bounds {
                origin: point(px(bit.at.0 - w / 2.), px(bit.at.1 - w / 2.)),
                size: size(px(w), px(w)),
            };
            window.paint_quad(fill(bounds, colour).corner_radii(px(w / 2.)));
            continue;
        }
        let (sin, cos) = bit.turn.sin_cos();
        let corner = |dx: f32, dy: f32| {
            point(
                px(bit.at.0 + dx * cos - dy * sin),
                px(bit.at.1 + dx * sin + dy * cos),
            )
        };
        let (w, h) = (w / 2., h / 2.);
        let corners = [corner(-w, -h), corner(w, -h), corner(w, h), corner(-w, h)];
        polygon(corners.into_iter(), colour, window);
    }
}
