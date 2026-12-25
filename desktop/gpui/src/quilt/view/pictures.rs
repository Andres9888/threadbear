// The quilt's pictures, drawn off the main thread: the quilt that's up, the
// one with the next square waiting to drop in, and the other quilt.
use super::{Page, QuiltView};
use crate::quilt::art::{Sheet, Sprites};
use gpui_kit::*;
use std::sync::Arc;
use std::time::Instant;
use threadbear_core::quilt as rules;

/// One quilt drawn, with `new` ready to drop in.
pub(super) struct Pictures {
    pub(super) quilt: usize,
    pub(super) new: Option<usize>,
    pub(super) sprites: Sprites,
}

/// Gives their memory back. Later, as this is called while the window draws.
pub(super) fn drop_later(old: Option<Pictures>, cx: &mut Context<QuiltView>) {
    if let Some(old) = old {
        cx.defer(move |cx| {
            old.sprites
                .all()
                .for_each(|image| cx.drop_image(image, None));
        });
    }
}

impl QuiltView {
    pub(super) fn draw_pictures(
        &mut self,
        quilt: usize,
        new: Option<usize>,
        cx: &mut Context<Self>,
    ) {
        let mut sewn = self.quilt.sewn_on(quilt, &self.played);
        let place = new.map(rules::on_quilt);
        if let Some(place) = place {
            sewn[place] = true;
        }
        let sheet = self.sheets[quilt].clone();
        let drawn = cx.background_executor().spawn(async move {
            let sheet = match sheet {
                Some(sheet) => sheet,
                None => Arc::new(Sheet::read(quilt)?),
            };
            let sprites = Sprites::draw(&sheet, &sewn, place);
            Ok::<_, image::ImageError>((sheet, sprites))
        });
        cx.spawn(async move |this, cx| {
            let drawn = drawn.await;
            this.update(cx, |this, cx| match drawn {
                Ok((sheet, sprites)) => {
                    this.sheets[quilt] = Some(sheet);
                    let drawn = Pictures {
                        quilt,
                        new,
                        sprites,
                    };
                    this.take_pictures(drawn, cx);
                }
                Err(e) => crate::quilt::log(&format!("can't read its pictures: {e}")),
            })
            .ok();
        })
        .detach();
    }

    /// The other quilt, for its small picture and to turn to.
    pub(super) fn draw_other(&mut self, cx: &mut Context<Self>) {
        if self.page == Page::Hanging && self.quilt.quilts() > 1 {
            self.draw_pictures(1 - self.which, None, cx);
        }
    }

    /// Puts pictures where they're wanted by now, or lets them go.
    fn take_pictures(&mut self, drawn: Pictures, cx: &mut Context<Self>) {
        let wanted = match self.page {
            Page::Celebration(new) => Some(new),
            _ => None,
        };
        let is_up = drawn.quilt == self.which && drawn.new == wanted;
        let place = if is_up {
            if self.started.is_none() {
                self.started = Some(Instant::now());
                self.last_frame = Instant::now();
            }
            &mut self.up
        } else if drawn.new.is_some() {
            &mut self.next
        } else if drawn.quilt != self.which {
            &mut self.other
        } else {
            return drop_later(Some(drawn), cx);
        };
        let old = place.replace(drawn);
        drop_later(old, cx);
        if is_up && self.page == Page::Share {
            self.draw_share(cx);
        }
        if let Some(quilt) = self.turning_to.take() {
            self.turn_to(quilt, cx);
        }
        cx.notify();
    }
}
