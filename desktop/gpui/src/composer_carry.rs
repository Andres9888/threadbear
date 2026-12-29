// Answers typed on a card that's gone before they were sent (issue 170): the
// next card's same question gets them, and any with no question to go to go
// in the message box, after what's typed there. Which goes where is
// card_carry.rs in the core. What was sent from here has left the card by
// then (`clear_picks`), and once Mike's replied from anywhere else what's left
// isn't wanted (`still_wanted`), so words he's sent never come back.
use crate::composer::Composer;
use crate::composer_card::{CardState, TypedAnswers};
use gpui_kit::*;
use threadbear_core::card_carry::{self, Carried};
use threadbear_core::composer::OWN_ANSWER;
use threadbear_core::inline_chips::draft_pieces;
use threadbear_core::reducer::{AfterCard, ImageRef};

impl Composer {
    /// A new card's up: the answers typed on `last` go to its questions, or
    /// to the message box. None when this box hasn't shown a card since the
    /// app started, and then it's what the drafts file has. Reads the
    /// transcript, so never while it's being drawn.
    pub(crate) fn carry_typed_answers(
        &mut self,
        last: Option<TypedAnswers>,
        cx: &mut Context<Self>,
    ) {
        let Some(last) = self.wanted_answers(last, cx) else {
            return;
        };
        let Some(card) = self
            .open_card(cx)
            .filter(|card| self.card.source_seq == Some(card.source_seq))
        else {
            return;
        };
        let Carried { placed, left } =
            card_carry::carry_answers(last.notes, &last.asked, &card, |ask| {
                self.card.picks.contains_key(&ask)
                    || self.card.notes.get(&ask).is_some_and(|n| !n.is_empty())
            });
        for (ask, note) in placed {
            self.card.put_answer(ask, note);
        }
        self.leftover.extend(left);
        self.push_card_state(cx);
        self.notify_transcript_card(cx);
        cx.notify();
    }

    /// Answers typed on the last card shown, with that card gone and no
    /// reply from Mike since: still to go somewhere, or to be kept until it's
    /// plain where.
    pub(crate) fn unsent_answers(&self, cx: &App) -> Option<TypedAnswers> {
        self.wanted_answers(self.card.typed_answers(), cx)
    }

    /// `last`, or what the drafts file has when this box hasn't shown a card,
    /// less what isn't wanted any more. None when nothing's left.
    fn wanted_answers(&self, last: Option<TypedAnswers>, cx: &App) -> Option<TypedAnswers> {
        let mut last = last.or_else(|| self.saved_answers(cx))?;
        if last.notes.is_empty() {
            return None;
        }
        let pane = self.pane.upgrade()?;
        let model = pane.read(cx).feed.model();
        last.notes = model.still_wanted(last.source_seq, last.notes);
        (!last.notes.is_empty()).then_some(last)
    }

    /// The same from the drafts file, for a card that went while this box
    /// wasn't up. None until the transcript's in. A card further back than
    /// the page that's in can't say what it asked, so its answers have no
    /// question to go to.
    fn saved_answers(&self, cx: &App) -> Option<TypedAnswers> {
        let thread = self.thread_id.as_deref()?;
        let (source_seq, notes) = crate::drafts::last_saved_card(thread, self.card.source_seq)?;
        let pane = self.pane.upgrade()?;
        let pane = pane.read(cx);
        if !pane.is_loaded() {
            return None;
        }
        Some(TypedAnswers {
            source_seq,
            asked: pane
                .feed
                .model()
                .card_from(source_seq)
                .map(|card| card.asks.clone())
                .unwrap_or_default(),
            notes,
        })
    }

    /// Whether there may be more to find than at the last look: that reads
    /// the saved drafts and the transcript, and the box is drawn at every key.
    fn anything_new(&mut self, cx: &App) -> bool {
        let Some(pane) = self.pane.upgrade() else {
            return false;
        };
        let looked = {
            let pane_now = pane.read(cx);
            let model = pane_now.feed.model();
            LookedAt {
                pane: pane.entity_id(),
                loaded: pane_now.is_loaded(),
                events: (model.first_seq(), model.last_seq()),
                rows: model.items().len(),
                drafts: crate::drafts::saved_version(),
            }
        };
        let new = self.looked_at.as_ref() != Some(&looked);
        self.looked_at = Some(looked);
        new
    }

    /// A later turn ended with no card of its own, so the answers typed on
    /// the last one have no question to go to.
    fn take_answers_with_no_card(&mut self, cx: &App) {
        if self.open_card(cx).is_some() {
            return;
        }
        let Some(typed) = self.unsent_answers(cx) else {
            return;
        };
        let replaced = self.pane.upgrade().is_some_and(|pane| {
            pane.read(cx).feed.model().after_card(typed.source_seq) == AfterCard::Replaced
        });
        if replaced {
            self.card = CardState::after(typed.source_seq, &self.card);
            self.leftover
                .extend(card_carry::all_left(typed.notes, &typed.asked));
        }
    }

    /// The message box's words as a draft, with the answers waiting to go in
    /// it.
    pub(crate) fn with_leftover(&self, draft: (String, Vec<ImageRef>)) -> (String, Vec<ImageRef>) {
        card_carry::join_to_draft(draft, &self.leftover)
    }

    /// Puts the answers left over in the message box, on lines of their own
    /// after what's there. The cursor and the keyboard stay where they are,
    /// and Undo takes them out again. Called as the box is drawn, with no
    /// message being edited in it.
    pub(crate) fn put_leftover_in_box(&mut self, window: &mut Window, cx: &mut Context<Self>) {
        if self.anything_new(cx) {
            self.take_answers_with_no_card(cx);
        }
        if self.leftover.is_empty() {
            return;
        }
        let input = self.input.clone();
        let (before, selection) = Self::text_and_selection(&input, cx);
        // They'd become part of a command, or of a word an input method is
        // still composing: they wait for it to go.
        if card_carry::is_command(&before) || input.read(cx).has_composition() {
            return;
        }
        let first = card_carry::starts_message(&before);
        let left = std::mem::take(&mut self.leftover);
        let (words, images) = card_carry::own_lines(&left, first);
        let new_line = if before.is_empty() || before.ends_with('\n') {
            ""
        } else {
            "\n"
        };
        let pieces = draft_pieces(&format!("{new_line}{words}"), images.len());
        let end = before.len();
        input.update(cx, |s, cx| s.set_selected_range(end..end, cx));
        self.place_pieces(&input, pieces, &images, window, cx);
        if !before.is_empty() {
            input.update(cx, |s, cx| s.set_selected_range(selection, cx));
        }
        // One ending "/compact" isn't a command being typed: with its list
        // up, Return would pick from it.
        self.palette.closed_at = Some(input.read(cx).value().to_string());
    }
}

/// What the box had to go by when it last looked for answers left over.
#[derive(PartialEq)]
pub(crate) struct LookedAt {
    /// Whose transcript: a box handed to another thread gets that one's.
    pane: EntityId,
    loaded: bool,
    events: (i64, i64),
    /// Another runner's turn can end before events that came first.
    rows: usize,
    drafts: u64,
}

impl CardState {
    /// An answer brought over from another card, in place of an empty box.
    fn put_answer(&mut self, ask: i64, note: threadbear_core::reducer::AskNote) {
        self.notes.insert(ask, note);
        self.picks.insert(ask, OWN_ANSWER);
        self.forget_box(ask);
    }
}
