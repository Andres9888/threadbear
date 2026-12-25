// Answering the open card from the keyboard, with the message box empty:
// a digit picks an answer of the ask in front (0 is Something else), ↑ and
// ↓ move a highlight through its answers, ← and → go between asks, Space
// picks the highlighted one, and Return sends as it always has. On the Done
// card the digits tick follow-ups. Open Decision Link (⌘O) opens the ask's
// first link; when that's a review, the keys pick there until Esc.
// threadbear_core::decision_keys decides what each key does; this does it.
use crate::composer::Composer;
use crate::style;
use crate::style::px;
use gpui_kit::prelude::*;
use gpui_kit::*;
use threadbear_core::composer::OWN_ANSWER;
use threadbear_core::decision_keys::{
    follow_up_key, AsksView, CardEffect, CardKey, Highlight, ListEffect,
};
use threadbear_core::reducer::AsksCard;
use threadbear_core::shortcuts::ShortcutCommand;

/// How wide a cap with one digit in it is.
pub(crate) const CAP_WIDTH: f32 = 16.;

/// A key drawn beside what it does: a small outlined cap, quiet, so a card
/// full of them still reads as answers. `on_accent` is for one on a filled
/// button.
pub(crate) fn key_cap(key: SharedString, on_accent: bool, cx: &App) -> impl IntoElement {
    let colour = if on_accent {
        style::on_accent_text(cx)
    } else {
        style::secondary_label(cx)
    };
    div()
        .flex_none()
        .min_w(px(CAP_WIDTH))
        .px(px(4.))
        .rounded(px(4.))
        .border_1()
        .border_color(colour.opacity(0.45))
        .text_color(colour)
        .text_size(px(10.5))
        .line_height(px(15.))
        .text_center()
        .child(key)
}

/// A digit for the first nine follow-ups; the rest are reached with ↑ ↓.
pub(crate) fn follow_up_digit(index: usize, count: usize) -> Option<SharedString> {
    (index < 9 && index < count).then(|| SharedString::from((index + 1).to_string()))
}

/// What each ask offers the keys: its answers, and whether it can still be
/// answered here.
fn asks_shape(card: &AsksCard) -> (Vec<usize>, Vec<bool>) {
    let choices = card
        .asks
        .iter()
        .map(|ask| threadbear_core::composer::choices(ask).len())
        .collect();
    let answerable = (0..card.asks.len()).map(|i| card.can_answer(i)).collect();
    (choices, answerable)
}

impl Composer {
    fn asks_view_front(&self, card: &AsksCard) -> Option<usize> {
        let (choices, answerable) = asks_shape(card);
        AsksView {
            choices: &choices,
            answerable: &answerable,
            picks: &self.card.picks,
            paged: crate::composer_card::is_paged(card),
            page: self.card.page,
        }
        .in_front(self.card.highlight)
    }

    /// As the card's drawn: which ask the keys are on, and the key that
    /// opens its link.
    pub(crate) fn prepare_card_keys(&mut self, card: &AsksCard, cx: &App) {
        self.card.keys_front = self.asks_view_front(card);
        self.card.link_shortcut = self.app.upgrade().and_then(|app| {
            app.read(cx)
                .shortcuts
                .key(ShortcutCommand::OpenDecisionLink)
                .map(|k| SharedString::from(k.display()))
        });
    }

    /// The digit beside an answer row of the ask the keys are on.
    pub(crate) fn card_row_key(&self, ask: usize, row: usize, own: bool) -> Option<SharedString> {
        if self.card.keys_on_review.is_some() || self.card.keys_front != Some(ask) {
            return None;
        }
        if own {
            Some("0".into())
        } else {
            (row < 9).then(|| SharedString::from((row + 1).to_string()))
        }
    }

    /// A key with no modifier, from the message box while it's empty. True
    /// when the card (or its review) took it, so the box doesn't type it.
    /// `held`: the key repeating. A repeat picks nothing, as a second pick
    /// takes the first back.
    pub(crate) fn card_key(
        &mut self,
        key: CardKey,
        held: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        if self.editing.is_some() || !self.input.read(cx).value().is_empty() {
            return false;
        }
        if let Some(review) = self.card.keys_on_review.clone() {
            match self.review_pane_key(&review, key, cx) {
                Some(Some(effect)) => {
                    if effect == ListEffect::Beep {
                        crate::composer_answers::beep();
                    }
                    return true;
                }
                // ↑ and ↓ aren't the review's: they move on the card.
                Some(None) => {}
                // The review's gone, answered or another's in its place: the keys are the card's again.
                None => {
                    self.card.keys_on_review = None;
                    self.notify_transcript_card(cx);
                }
            }
        }
        // Scrolled away, he can't see what a key would pick.
        if self.card.offscreen {
            return false;
        }
        let Some(card) = self.open_card(cx) else {
            return false;
        };
        self.sync_card(&card, cx);
        if card.is_done() {
            return self.follow_up_card_key(&card, key, held, window, cx);
        }
        let (choices, answerable) = asks_shape(&card);
        let effect = AsksView {
            choices: &choices,
            answerable: &answerable,
            picks: &self.card.picks,
            paged: crate::composer_card::is_paged(&card),
            page: self.card.page,
        }
        .key(self.card.highlight, key);
        let Some(effect) = effect else {
            return false;
        };
        match effect {
            CardEffect::Pick { .. } if held => {}
            // Just answered, with no ask left to move on to: a quick second
            // press would take the answer back.
            CardEffect::Pick { ask, .. } if self.card.leaving == Some(ask) => {
                crate::composer_answers::beep();
            }
            CardEffect::Pick { ask, answer, keep } => {
                if !keep {
                    self.card.highlight = None;
                } else if answer == OWN_ANSWER {
                    // Its box takes the keys now; the highlight would be stale.
                    self.card.highlight = None;
                }
                self.pick_answer(ask, answer, window, cx);
            }
            CardEffect::Highlight(h) => self.set_highlight(Some(h), cx),
            CardEffect::Page(page) => {
                self.card.highlight = None;
                self.turn_page(page, window, cx);
            }
            CardEffect::Beep => crate::composer_answers::beep(),
        }
        true
    }

    fn follow_up_card_key(
        &mut self,
        card: &AsksCard,
        key: CardKey,
        held: bool,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(effect) = follow_up_key(card.next.len(), self.card.follow_highlight, key) else {
            return false;
        };
        match effect {
            ListEffect::Toggle(_) if held => {}
            ListEffect::Toggle(index) => self.toggle_follow_up(index, window, cx),
            ListEffect::Highlight(index) => {
                self.card.follow_highlight = Some(index);
                self.notify_transcript_card(cx);
                cx.notify();
            }
            ListEffect::Beep => crate::composer_answers::beep(),
        }
        true
    }

    fn set_highlight(&mut self, highlight: Option<Highlight>, cx: &mut Context<Self>) {
        self.card.highlight = highlight;
        self.notify_transcript_card(cx);
        cx.notify();
    }

    /// Esc: back from the review to the card, or the highlight off. True
    /// when it did either.
    pub(crate) fn card_escape(&mut self, cx: &mut Context<Self>) -> bool {
        if self.card.keys_on_review.take().is_none()
            && self.card.highlight.take().is_none()
            && self.card.follow_highlight.take().is_none()
        {
            return false;
        }
        self.notify_transcript_card(cx);
        cx.notify();
        true
    }

    /// Open Decision Link: the first link of the ask the keys are on, and
    /// the cursor back in the message box after, so the keys go on working.
    /// A review takes the keys till Esc. False when there's none to open.
    pub(crate) fn open_decision_link(
        &mut self,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(card) = self.open_card(cx) else {
            return false;
        };
        self.sync_card(&card, cx);
        let Some(front) = self.asks_view_front(&card) else {
            return false;
        };
        let home = crate::files::home_dir();
        let Some(target) = card.asks[front]
            .links
            .iter()
            .find_map(|link| link.target(&home))
        else {
            return false;
        };
        self.card.keys_on_review = target.strip_prefix("review:").map(str::to_owned);
        self.open_ask_link(&target, window, cx);
        let this = cx.entity().downgrade();
        window.defer(cx, move |window, cx| {
            this.update(cx, |this, cx| {
                this.focus(window, cx);
                crate::web_panels::keyboard_to_app(window);
                this.notify_transcript_card(cx);
            })
            .ok();
        });
        cx.notify();
        true
    }

    /// For scripts: the highlighted row as [ask, answer], counted from 1
    /// (one past the last answer is Something else), the follow-up
    /// highlighted, the ask the keys are on, and whether they're on its review.
    pub(crate) fn card_keys_dump(&self) -> serde_json::Value {
        serde_json::json!({
            "highlight": self.card.highlight.map(|h| [h.ask + 1, h.row + 1]),
            "followUp": self.card.follow_highlight.map(|i| i + 1),
            "front": self.card.keys_front.map(|a| a + 1),
            "onReview": self.card.keys_on_review.is_some(),
        })
    }
}
