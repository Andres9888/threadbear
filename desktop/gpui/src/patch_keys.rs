// ⌃1 to ⌃9 press the patch buttons over the message box. Each shows its
// number, and its whole key while ⌘ is held (patches.rs draws both). One whose patch says `confirm`
// waits for Return first, whatever has the focus. threadbear_core::patch_keys
// decides what each key does; this does it.
use crate::app::Threadbear;
use crate::highlights::SidePane;
use crate::thread::ThreadPane;
use gpui_kit::*;
use std::collections::HashMap;
use std::time::Duration;
use threadbear_core::highlights::Action;
use threadbear_core::patch_keys::{self as rules, Answer};
use threadbear_core::shortcuts::{ShortcutBindings, ShortcutKey};

const MACOS: bool = cfg!(target_os = "macos");

/// How long a button waits for Return. A Return pressed later is for
/// something else.
const WAIT: Duration = Duration::from_secs(8);

/// A button whose key was pressed, waiting for Return.
pub(crate) struct Asking {
    pub(crate) action: Action,
    pub(crate) thread_id: String,
    index: usize,
    window: AnyWindowHandle,
    /// Its timer, which goes with it.
    _timeout: Task<()>,
}

fn pressed(k: &Keystroke) -> Option<ShortcutKey> {
    let m = &k.modifiers;
    (!m.function).then(|| ShortcutKey {
        key: k.key.clone(),
        command: m.platform,
        option: m.alt,
        control: m.control,
        shift: m.shift,
    })
}

/// Return for a waiting button, before a message box or a card takes it.
pub(crate) fn install(app: WeakEntity<Threadbear>, cx: &mut App) {
    cx.intercept_keystrokes(move |event, window, cx| {
        let took = app.update(cx, |this, cx| {
            this.answer_patch_button(&event.keystroke, window, cx)
        });
        if took.unwrap_or(false) {
            cx.stop_propagation();
        }
    })
    .detach();
}

impl Threadbear {
    /// The thread whose buttons the keys press: the one in a panel of its own
    /// while its box has the focus, else the main panel's, while that shows it.
    fn patch_button_pane(&self, window: &Window, cx: &App) -> Option<Entity<ThreadPane>> {
        self.focused_panel_pane(window, cx)
            .or_else(|| self.pane.clone().filter(|_| !self.thread_covered()))
    }

    /// Home or a project's page is over the main panel's thread.
    pub(crate) fn thread_covered(&self) -> bool {
        self.home_page().is_some() || self.projects.open.is_some()
    }

    /// ⌃1 to ⌃9. True when it was one of these, so nothing else takes it.
    pub(crate) fn press_patch_button(
        &mut self,
        event: &KeyDownEvent,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some(index) = pressed(&event.keystroke).and_then(|k| rules::index(&k, MACOS)) else {
            return false;
        };
        if crate::terminal::has_focus(window, cx)
            || rules::key(index, &self.shortcuts, MACOS).is_none()
        {
            return false;
        }
        let Some(pane) = self.patch_button_pane(window, cx) else {
            return false;
        };
        let (thread_id, actions) = {
            let thread = &pane.read(cx).summary;
            (
                thread.id.clone(),
                rules::ordered(&thread.actions(), &thread.patches()),
            )
        };
        if actions.is_empty() {
            return false;
        }
        // Held down, a key repeats: one press, one message.
        if event.is_held {
            return true;
        }
        let Some(action) = actions.into_iter().nth(index) else {
            crate::composer_answers::beep();
            return true;
        };
        if action.confirm {
            let handle = window.window_handle();
            self.side.update(cx, |side, cx| {
                side.ask_first(action, thread_id, index, handle, cx);
            });
        } else {
            self.run_patch_button(action, thread_id, cx);
        }
        true
    }

    /// Afterwards, as a click would: running one can update the app (an error
    /// to show), which is being updated while it takes the key.
    fn run_patch_button(&self, action: Action, thread_id: String, cx: &mut Context<Self>) {
        let side = self.side.clone();
        cx.defer(move |cx| {
            side.update(cx, |side, cx| side.run_action(&action, thread_id, cx));
        });
    }

    /// A key while a button waits. True when it goes no further.
    fn answer_patch_button(
        &mut self,
        k: &Keystroke,
        window: &mut Window,
        cx: &mut Context<Self>,
    ) -> bool {
        let Some((index, thread_id)) = self
            .side
            .read(cx)
            .panels
            .asking
            .as_ref()
            .filter(|a| a.window == window.window_handle())
            .map(|a| (a.index, a.thread_id.clone()))
        else {
            return false;
        };
        // A modifier on its own is a key on its way.
        if matches!(
            k.key.as_str(),
            "shift" | "control" | "alt" | "platform" | "function"
        ) {
            return false;
        }
        // Another thread is in front now, so Return is for that one.
        let in_front = self
            .patch_button_pane(window, cx)
            .is_some_and(|pane| pane.read(cx).summary.id == thread_id);
        let answer = match pressed(k).filter(|_| in_front) {
            Some(key) => rules::answer(&key, index, MACOS),
            None => Answer::CancelAndPass,
        };
        if answer == Answer::Wait {
            self.side.update(cx, |side, cx| side.keep_asking(cx));
            return true;
        }
        let asked = self.side.update(cx, |side, cx| side.stop_asking(cx));
        if let Some(asked) = asked.filter(|_| answer == Answer::Run) {
            let same = self.patch_button_pane(window, cx).is_some_and(|pane| {
                rules::still_asked(&asked.action, &pane.read(cx).summary.actions())
            });
            if same {
                self.run_patch_button(asked.action, asked.thread_id, cx);
            } else {
                crate::composer_answers::beep();
            }
        }
        answer != Answer::CancelAndPass
    }

    /// A click anywhere: never mind.
    pub(crate) fn forget_patch_button(&mut self, cx: &mut Context<Self>) {
        if self.side.read(cx).panels.asking.is_some() {
            self.side.update(cx, |side, cx| {
                side.stop_asking(cx);
            });
        }
    }
}

impl SidePane {
    fn ask_first(
        &mut self,
        action: Action,
        thread_id: String,
        index: usize,
        window: AnyWindowHandle,
        cx: &mut Context<Self>,
    ) {
        self.panels.asking = Some(Asking {
            action,
            thread_id,
            index,
            window,
            _timeout: Self::ask_timeout(cx),
        });
        cx.notify();
    }

    /// Its key again: the wait starts over.
    fn keep_asking(&mut self, cx: &mut Context<Self>) {
        if let Some(asked) = &mut self.panels.asking {
            asked._timeout = Self::ask_timeout(cx);
        }
    }

    fn ask_timeout(cx: &mut Context<Self>) -> Task<()> {
        cx.spawn(async move |this, cx| {
            cx.background_executor().timer(WAIT).await;
            this.update(cx, |side, cx| {
                side.stop_asking(cx);
            })
            .ok();
        })
    }

    fn stop_asking(&mut self, cx: &mut Context<Self>) -> Option<Asking> {
        let asked = self.panels.asking.take();
        if asked.is_some() {
            cx.notify();
        }
        asked
    }

    /// Whether this thread's button is the one waiting for Return.
    pub(crate) fn is_asking(&self, thread_id: &str, action_id: &str) -> bool {
        self.panels
            .asking
            .as_ref()
            .is_some_and(|a| a.thread_id == thread_id && a.action.id == action_id)
    }
}

/// The number on a button, from its key: the 1 of ⌃1.
pub(crate) fn number(key: &str) -> SharedString {
    key.trim_start_matches('⌃').to_owned().into()
}

/// Each button's key as it's shown, by the button's id.
pub(crate) fn labels(
    ordered: &[Action],
    bindings: &ShortcutBindings,
) -> HashMap<String, SharedString> {
    ordered
        .iter()
        .enumerate()
        .filter_map(|(i, a)| {
            let key = rules::key(i, bindings, MACOS)?;
            Some((a.id.clone(), key.display().into()))
        })
        .collect()
}
