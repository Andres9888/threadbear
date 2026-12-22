// The share animation as a GIF: every frame drawn on a few threads, one set of
// 255 colours for all of them, and only the pixels that changed kept, which
// is what gets eight seconds under a few megabytes.
use super::art::{ShareArtist, Sheet};
use color_quant::NeuQuant;
use image::RgbaImage;
use std::sync::Arc;
use threadbear_core::quilt::Share;

/// Hundredths of a second a frame is up: about 14 a second.
const DELAY: u16 = 7;
/// 800 by 450.
const SCALE: f32 = 2. / 3.;
/// What a pixel the same as the last frame's is written as.
const SAME: u8 = 255;

/// The nearest of the 255 colours, remembered by its top six bits a part.
struct Palette {
    colours: NeuQuant,
    nearest: Vec<u8>,
}

impl Palette {
    fn new(from: &[&RgbaImage]) -> Self {
        let sample: Vec<u8> = from
            .iter()
            .flat_map(|p| p.pixels().step_by(5).flat_map(|p| p.0))
            .collect();
        let colours = NeuQuant::new(5, 255, &sample);
        let nearest = (0..1u32 << 18)
            .map(|i| {
                let part = |shift: u32| ((((i >> shift) & 63) << 2) | 2) as u8;
                (colours.index_of(&[part(12), part(6), part(0), 255]) as u8).min(SAME - 1)
            })
            .collect();
        Palette { colours, nearest }
    }

    /// The picture in these colours. A fixed pattern of dots a shade either
    /// way keeps the background's fade from banding, and is the same every
    /// frame, so what's still stays the same.
    fn apply(&self, picture: &RgbaImage) -> Vec<u8> {
        const DOTS: [[i16; 4]; 4] = [
            [-4, 0, -3, 1],
            [2, -2, 3, -1],
            [-3, 1, -4, 0],
            [3, -1, 2, -2],
        ];
        picture
            .enumerate_pixels()
            .map(|(x, y, pixel)| {
                let nudge = DOTS[(y % 4) as usize][(x % 4) as usize];
                let part = |c: u8| usize::from((i16::from(c) + nudge).clamp(0, 255) as u8 >> 2);
                self.nearest[part(pixel.0[0]) << 12 | part(pixel.0[1]) << 6 | part(pixel.0[2])]
            })
            .collect()
    }
}

/// The smallest box holding every pixel that isn't `SAME`: left, top, width,
/// height.
fn changed(frame: &[u8], width: usize) -> Option<(usize, usize, usize, usize)> {
    let mut found: Option<(usize, usize, usize, usize)> = None;
    for (y, row) in frame.chunks_exact(width).enumerate() {
        let Some(from) = row.iter().position(|c| *c != SAME) else {
            continue;
        };
        let to = row.iter().rposition(|c| *c != SAME).unwrap_or(from);
        found = Some(match found {
            None => (from, y, to, y),
            Some((l, t, r, _)) => (l.min(from), t, r.max(to), y),
        });
    }
    found.map(|(l, t, r, b)| (l, t, r - l + 1, b - t + 1))
}

pub(super) fn encode(sheet: Arc<Sheet>, share: &Share) -> Result<Vec<u8>, gif::EncodingError> {
    let artist = ShareArtist::new(sheet, share.clone(), SCALE);
    let step = f32::from(DELAY) / 100.;
    let count = (share.length / step) as usize;
    let end = artist.picture(share.still_at());
    let palette = Palette::new(&[&artist.picture(0.), &artist.picture(share.done), &end]);
    let (width, height) = (end.width() as usize, end.height() as usize);
    // Half the cores: the app carries on meanwhile.
    let threads = std::thread::available_parallelism().map_or(2, |n| (n.get() / 2).max(1));
    let mut frames: Vec<Vec<u8>> = vec![Vec::new(); count];
    std::thread::scope(|scope| {
        for (n, share_of) in frames
            .chunks_mut(count.div_ceil(threads).max(1))
            .enumerate()
        {
            let (artist, palette) = (&artist, &palette);
            let first = n * count.div_ceil(threads).max(1);
            scope.spawn(move || {
                for (i, frame) in share_of.iter_mut().enumerate() {
                    *frame = palette.apply(&artist.picture((first + i) as f32 * step));
                }
            });
        }
    });
    let mut out = Vec::new();
    let mut colours = palette.colours.color_map_rgb();
    colours.resize(256 * 3, 0);
    let mut encoder = gif::Encoder::new(&mut out, width as u16, height as u16, &colours)?;
    encoder.set_repeat(gif::Repeat::Infinite)?;
    let mut last: Vec<u8> = Vec::new();
    for frame in frames {
        let mut pixels = frame.clone();
        for (now, before) in pixels.iter_mut().zip(&last) {
            if now == before {
                *now = SAME;
            }
        }
        let (left, top, w, h) = changed(&pixels, width).unwrap_or((0, 0, 1, 1));
        let cut: Vec<u8> = pixels
            .chunks_exact(width)
            .skip(top)
            .take(h)
            .flat_map(|row| &row[left..left + w])
            .copied()
            .collect();
        encoder.write_frame(&gif::Frame {
            left: left as u16,
            top: top as u16,
            width: w as u16,
            height: h as u16,
            delay: DELAY,
            transparent: Some(SAME),
            dispose: gif::DisposalMethod::Keep,
            buffer: cut.into(),
            ..Default::default()
        })?;
        last = frame;
    }
    drop(encoder);
    Ok(out)
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_what_changed_is_kept() {
        let s = SAME;
        assert_eq!(changed(&[s; 12], 4), None);
        #[rustfmt::skip]
        let frame = [
            s, s, s, s,
            s, 3, s, s,
            s, s, 9, s,
        ];
        assert_eq!(changed(&frame, 4), Some((1, 1, 2, 2)));
    }

    #[test]
    fn it_plays_the_whole_thing_in_a_few_megabytes() {
        let sheet = Arc::new(Sheet::read().unwrap());
        let share = Share::new(&[0, 6, 7, 1, 8, 11, 9, 4, 13, 10, 2], 5000);
        let bytes = encode(sheet, &share).unwrap();
        assert!(bytes.len() < 6_000_000, "{}", bytes.len());
        if let Ok(dir) = std::env::var("THREADBEAR_QUILT_SHOTS") {
            std::fs::write(std::path::Path::new(&dir).join("share.gif"), &bytes).unwrap();
        }
        let mut read = gif::DecodeOptions::new().read_info(&bytes[..]).unwrap();
        assert_eq!((read.width(), read.height()), (800, 450));
        let (mut frames, mut length) = (0, 0.);
        while let Some(frame) = read.next_frame_info().unwrap() {
            frames += 1;
            length += f32::from(frame.delay) / 100.;
        }
        assert!(frames > 100);
        assert!((length - share.length).abs() < 0.2, "{length}");
    }
}
