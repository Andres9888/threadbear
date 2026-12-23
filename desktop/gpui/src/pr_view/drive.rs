// For the specs: what the PR panel's Activity and reply box say (the dump),
// and `pr-reply`, which works the box of the PR on show as its buttons do.

use super::activity::is_bot_open;
use super::reply::drawn_rows;
use super::{PrPanes, PrUi};
use crate::highlights::SidePane;
use gpui_kit::*;
use serde_json::{json, Value};
use std::path::PathBuf;
use threadbear_core::pr_activity::{self as act, activity_key, ActivityRow};
use threadbear_core::pr_reply::{self as rules, ActivitySort, DraftReads};
use threadbear_core::pull_requests::{PrActivity, PrView};

/// The words of a comment on its way, which count as in Activity already.
fn sent_words(ui: Option<&PrUi>) -> Vec<String> {
    let Some(reply) = ui.map(|u| &u.reply) else {
        return Vec::new();
    };
    reply
        .posted
        .iter()
        .chain(reply.held.as_ref())
        .map(|h| h.text.clone())
        .collect()
}

pub(super) fn describe_words(pr: &PrView, ui: Option<&PrUi>) -> Vec<String> {
    let mut words: Vec<String> = pr.activity.iter().map(|a| a.body.clone()).collect();
    words.extend(sent_words(ui));
    words
}

/// Each row in the order it's drawn: who, folded or open, a bot's one-line
/// summary, its reactions and what its buttons and menu offer.
pub(super) fn describe_rows(prs: &PrPanes, pr: &PrView, ui: Option<&PrUi>) -> Value {
    let sort = prs.sort();
    let (rows, _) = drawn_rows(pr, sort, None);
    let mut list: Vec<Value> = rows
        .iter()
        .filter_map(|row| match row {
            ActivityRow::Person(i) => {
                let a = pr.activity.get(*i)?;
                Some(json!({ "author": a.author, "bot": false, "full": true, "did": act::verdict_words(a), "reactions": describe_reactions(a, ui), "actions": list_actions(a) }))
            }
            ActivityRow::Bot(run) => {
                let entries: Vec<&PrActivity> =
                    run.iter().filter_map(|i| pr.activity.get(*i)).collect();
                let (head, latest) = (entries.first()?, entries.last()?);
                let open = is_bot_open(ui, &row.key(&pr.activity));
                let mut inner: Vec<Value> = if open && entries.len() > 1 {
                    entries
                        .iter()
                        .map(|e| json!({ "summary": act::summarise_activity_body(e), "open": is_bot_open(ui, &activity_key(e)) }))
                        .collect()
                } else {
                    Vec::new()
                };
                if sort == ActivitySort::Newest {
                    inner.reverse();
                }
                // Folded, it has no buttons or reactions on show.
                let (reactions, actions) = if open && entries.len() == 1 {
                    (describe_reactions(head, ui), list_actions(head))
                } else {
                    (json!([]), Vec::new())
                };
                Some(json!({ "author": head.author, "bot": true, "full": false, "count": entries.len(), "summary": act::summarise_activity_body(latest), "open": open, "entries": inner, "reactions": reactions, "actions": actions }))
            }
        })
        .collect();
    let me = pr
        .activity
        .iter()
        .find(|a| a.mine)
        .map_or("You", |a| a.author.as_str());
    let sent = sent_words(ui).into_iter().map(
        |_| json!({ "author": me, "bot": false, "full": true, "did": "commented", "reactions": [], "actions": [] }),
    );
    match sort {
        ActivitySort::Oldest => list.extend(sent),
        ActivitySort::Newest => list = sent.chain(list).collect(),
    }
    json!(list)
}

fn describe_reactions(a: &PrActivity, ui: Option<&PrUi>) -> Value {
    let shown = match ui {
        Some(ui) => rules::shown_reactions(a, &ui.reply.reacting),
        None => a.reactions.clone(),
    };
    json!(shown)
}

/// What `entry_tools` and `entry_menu` offer on an entry.
fn list_actions(a: &PrActivity) -> Vec<&'static str> {
    let words = !a.body.trim().is_empty();
    let offers = [
        ("Quote", words),
        ("React", a.id.is_some()),
        ("Edit", a.mine && a.id.is_some()),
        ("Copy link", a.url.is_some()),
        ("Copy as Markdown", words),
        ("Start a thread about this", true),
        ("Open on GitHub", a.url.is_some()),
    ];
    offers
        .into_iter()
        .filter_map(|(name, there)| there.then_some(name))
        .collect()
}

/// Who wrote the row under "New since you last looked", if it's drawn.
pub(super) fn describe_new_line(prs: &PrPanes, pr: &PrView, ui: Option<&PrUi>) -> Option<String> {
    let (rows, line) = drawn_rows(pr, prs.sort(), ui.and_then(|u| u.reply.seen));
    let first = match rows.get(line?)? {
        ActivityRow::Person(i) => *i,
        ActivityRow::Bot(run) => *run.first()?,
    };
    pr.activity.get(first).map(|a| a.author.clone())
}

pub(super) fn describe_reply(prs: &PrPanes, ui: Option<&PrUi>) -> Value {
    let empty = PrUi::default();
    let ui = &ui.unwrap_or(&empty).reply;
    json!({
        "open": ui.open,
        "text": ui.text,
        "mode": if ui.preview { "preview" } else { "write" },
        "replyingTo": ui.to.as_ref().map(|to| to.author.clone()),
        "editing": ui.editing.is_some(),
        "pictures": ui.pictures.len(),
        "picturesComing": ui.pictures.iter().filter(|p| p.path.is_none()).count(),
        "gaps": ui.gaps(),
        "drafting": ui.drafting.is_some(),
        "drafted": ui.before_draft.is_some(),
        "draftWaiting": ui.spare_draft.is_some(),
        "reads": match prs.reads() { DraftReads::Thread => "thread", DraftReads::Pr => "pr" },
        "holding": ui.held.as_ref().is_some_and(|h| !h.sending),
        "sending": ui.held.as_ref().is_some_and(|h| h.sending),
        "confirmGap": ui.confirm_gap,
        "note": ui.note.as_ref().map(|n| n.words().to_owned()),
    })
}

impl SidePane {
    /// The latest entry by `author`.
    fn entry_by(&self, url: &str, author: &str) -> Result<PrActivity, String> {
        self.prs
            .ready(url)
            .and_then(|pr| pr.activity.iter().rev().find(|a| a.author == author))
            .cloned()
            .ok_or_else(|| format!("nothing on the PR by {author}"))
    }

    /// `pr-reply`: one of the box's or a comment's buttons, by `do`.
    pub(crate) fn reply_command(
        &mut self,
        cmd: &Value,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> Result<(), String> {
        let url = self.prs.shown.clone().ok_or("no PR is showing")?;
        let url = url.as_str();
        let text = |key: &str| {
            cmd[key]
                .as_str()
                .ok_or_else(|| format!("{key} is required"))
        };
        match text("do")? {
            "open" => self.open_reply(url, cx),
            "fold" => self.fold_reply(url, cx),
            "type" => self.type_reply(url, text("text")?, cx),
            "preview" => self.preview_reply(url, true, cx),
            "write" => self.preview_reply(url, false, cx),
            "draft" => self.draft_reply(url, cx),
            "undo-draft" => self.undo_draft(url, cx),
            "use-draft" => self.use_spare_draft(url, cx),
            "reads" => self.switch_reads(cx),
            "comment" => self.press_comment(url, cx),
            "undo" => {
                if self.prs.ui.get(url).is_none_or(|u| u.reply.held.is_none()) {
                    return Err("no comment is waiting".into());
                }
                self.undo_comment(url, cx)
            }
            "sort" => self.switch_sort(cx),
            "attach" => {
                let path = PathBuf::from(text("path")?);
                self.add_pictures(url, vec![path], cx)
            }
            "quote" => {
                let a = self.entry_by(url, text("author")?)?;
                match cmd["words"].as_str() {
                    Some(words) => self.quote_in_reply(url, Some(&activity_key(&a)), words, cx),
                    None => self.quote_entry(url, &activity_key(&a), cx),
                }
            }
            "react" => {
                let a = self.entry_by(url, text("author")?)?;
                let id = a.id.clone().ok_or("this runner has no reactions")?;
                let content = text("content")?;
                let ui = &self.reply(url).reacting;
                let mine = rules::shown_reactions(&a, ui)
                    .iter()
                    .any(|r| r.content == content && r.mine);
                self.react(url, &id, content, !mine, cx)
            }
            "edit" => {
                let a = self.entry_by(url, text("author")?)?;
                if !a.mine || a.id.is_none() {
                    return Err(format!("{}'s comment isn't yours to edit", a.author));
                }
                self.start_edit(url, &activity_key(&a), cx);
                if let Some(words) = cmd["text"].as_str() {
                    self.reply(url).retype(words.to_owned());
                    self.press_comment(url, cx);
                }
            }
            other => return Err(format!("pr-reply can't {other:?}")),
        }
        // What a button put in goes into the box before the next command.
        self.put_in_box(url, window, cx);
        cx.notify();
        Ok(())
    }

    /// Types an answer: under the quote at the top, in place of any there.
    fn type_reply(&mut self, url: &str, words: &str, cx: &mut Context<Self>) {
        let quote = rules::leading_quote(&self.reply(url).text).to_owned();
        let text = if quote.is_empty() {
            words.to_owned()
        } else {
            format!("{quote}\n\n{words}")
        };
        self.reply(url).retype(text);
        self.open_reply(url, cx);
    }
}
