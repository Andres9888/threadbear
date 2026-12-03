// Hearing folders change on this machine (`foundation.filewatch`), as the
// Swift app's DispatchSource watches do for the folder browser and an open
// file: notify's watcher (FSEvents on the Mac, inotify on Linux,
// ReadDirectoryChangesW on Windows), already in the build through gpui-kit.
// Only folders are watched, each on its own (not what's inside its folders):
// a file is heard through its folder, which also hears an agent's atomic write
// (a new file renamed over the old one) that a watch on the file would lose.
//
// What's heard is only a nudge: the folder or file is then read again through
// the runner, as everything the pane shows is.
//
// The watcher lives on a thread of its own, never the main thread: on the Mac
// starting or stopping a watch waits on the file events service
// (FSEventStreamStart, and the stream's thread joined on stop), which a big
// delete elsewhere can keep busy for seconds. On 2 Dec two fuzz rounds caught
// the app's main thread stuck 4 to 18 s at its start in the watch on
// shortcuts.json's folder (hang-watch.feature). A watch that starts late
// nudges its owner once, for whatever changed while it was starting; a quick
// one doesn't, as before, so an open file isn't read again for nothing.
use gpui_kit::*;
use notify::{RecursiveMode, Watcher as _};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicBool, Ordering};
use std::sync::{mpsc, Arc, Mutex};
use std::time::{Duration, Instant};

/// A watch that starts this long after it was first asked for nudges its
/// owner once it has: a change in between was heard by nobody.
const LATE: Duration = Duration::from_millis(100);
/// How often the same set is asked again while one of it couldn't be watched.
const RETRY: Duration = Duration::from_secs(2);

/// A watch on some folders, telling its owner which of them changed.
pub(crate) struct FolderWatch {
    /// To the watcher's thread, which ends (dropping the watcher there) when this goes.
    asks: mpsc::Sender<Ask>,
    /// The folders last asked for: the watcher's thread may still be on them.
    asked: HashSet<String>,
    /// Set by the watcher's thread when one of them couldn't be watched, so
    /// the same set asked again tries it again (a folder made since).
    missed: Arc<AtomicBool>,
    /// When `asked` was last sent.
    sent: Instant,
    /// Set when this goes, so the watcher's thread starts nothing more for it.
    gone: Arc<AtomicBool>,
    _task: Task<()>,
}

enum Ask {
    /// Watch exactly these, asked at this time.
    Set(HashSet<String>, Instant),
    /// Say what's watched once everything asked before has been done.
    Watched(futures::channel::oneshot::Sender<HashSet<String>>),
}

/// What the watcher's thread tells the owner's task.
enum Heard {
    /// The paths the system named.
    Paths(Vec<PathBuf>),
    /// This folder's watch started late (`LATE`).
    Started(String),
}

impl Drop for FolderWatch {
    fn drop(&mut self) {
        self.gone.store(true, Ordering::Relaxed);
    }
}

impl FolderWatch {
    /// A watch that calls `changed` on its owner with the folders (as they
    /// were asked for) something happened in, or to, and the paths the system
    /// named (real ones), for a watch on one file in its folder to pick out.
    /// No paths means the folder's watch started late: anything in it may
    /// have changed unheard while it did.
    pub(crate) fn new<T: 'static>(
        cx: &mut Context<T>,
        changed: impl Fn(&mut T, Vec<String>, Vec<PathBuf>, &mut Context<T>) + 'static,
    ) -> Option<Self> {
        // Each folder watched, by its real path (what the system reports, after
        // symlinks: /tmp is /private/tmp on the Mac) to the path it was asked
        // for. Written only by the watcher's thread, never held across a watch.
        let folders: Arc<Mutex<HashMap<PathBuf, String>>> = Arc::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Heard>();
        let started = tx.clone();
        // Making one starts nothing yet (no stream on the Mac): only `watch` waits.
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if let Ok(event) = event {
                // Nothing to hear in a file being read.
                if !matches!(event.kind, notify::EventKind::Access(_)) {
                    let _ = tx.send(Heard::Paths(event.paths));
                }
            }
        })
        .ok()?;
        let (asks, asked) = mpsc::channel::<Ask>();
        let gone = Arc::new(AtomicBool::new(false));
        let missed = Arc::new(AtomicBool::new(false));
        let thread = Watching {
            watcher,
            folders: HashMap::new(),
            published: folders.clone(),
            started,
            gone: gone.clone(),
            missed: missed.clone(),
        };
        std::thread::Builder::new()
            .name("folder watch".into())
            .spawn(move || thread.run(asked))
            .ok()?;
        let task = cx.spawn(async move |this, cx| {
            while let Some(heard) = rx.recv().await {
                let (touched, paths) = match heard {
                    Heard::Started(folder) => (vec![folder], Vec::new()),
                    Heard::Paths(paths) => {
                        let Ok(folders) = folders.lock() else {
                            continue;
                        };
                        let mut out: Vec<String> = Vec::new();
                        for path in &paths {
                            // The folder itself, or the one it's in.
                            let found = folders
                                .get(path)
                                .or_else(|| path.parent().and_then(|p| folders.get(p)));
                            if let Some(folder) = found {
                                if !out.contains(folder) {
                                    out.push(folder.clone());
                                }
                            }
                        }
                        (out, paths)
                    }
                };
                if touched.is_empty() {
                    continue;
                }
                if this
                    .update(cx, |this, cx| changed(this, touched, paths, cx))
                    .is_err()
                {
                    break;
                }
            }
        });
        Some(FolderWatch {
            asks,
            asked: HashSet::new(),
            missed,
            sent: Instant::now(),
            gone,
            _task: task,
        })
    }

    /// Watches exactly `wanted`: new ones start, ones no longer wanted stop,
    /// on the watcher's thread, so this never waits. The same set again asks
    /// for nothing (folders.rs asks at each draw) unless one of it couldn't
    /// be watched, which is then tried again every `RETRY` at most.
    pub(crate) fn set(&mut self, wanted: &HashSet<String>) {
        if *wanted == self.asked
            && (self.sent.elapsed() < RETRY || !self.missed.swap(false, Ordering::Relaxed))
        {
            return;
        }
        self.asked = wanted.clone();
        self.sent = Instant::now();
        let _ = self.asks.send(Ask::Set(wanted.clone(), self.sent));
    }

    /// The folders watched, as they were asked for, once every `set` before
    /// this has been done: empty if none could be (or the watcher has gone).
    pub(crate) fn watched(&self) -> impl std::future::Future<Output = HashSet<String>> {
        let (tx, rx) = futures::channel::oneshot::channel();
        let _ = self.asks.send(Ask::Watched(tx));
        async move { rx.await.unwrap_or_default() }
    }
}

/// The watcher's thread's own: the watcher, and what it watches.
struct Watching {
    watcher: notify::RecommendedWatcher,
    folders: HashMap<PathBuf, String>,
    /// `folders` as the owner's task looks events up in it.
    published: Arc<Mutex<HashMap<PathBuf, String>>>,
    started: tokio::sync::mpsc::UnboundedSender<Heard>,
    gone: Arc<AtomicBool>,
    missed: Arc<AtomicBool>,
}

fn publish(
    published: &Mutex<HashMap<PathBuf, String>>,
    change: impl FnOnce(&mut HashMap<PathBuf, String>),
) {
    if let Ok(mut shared) = published.lock() {
        change(&mut shared);
    }
}

impl Watching {
    /// Does each ask in turn, and drops the watcher (which waits on the system
    /// too) here once its FolderWatch has gone. Sets that queued up while one
    /// was slow are done as the newest of them.
    fn run(mut self, asked: mpsc::Receiver<Ask>) {
        while let Ok(ask) = asked.recv() {
            let mut wanted: Option<(HashSet<String>, Instant)> = None;
            let mut replies = Vec::new();
            for ask in std::iter::once(ask).chain(asked.try_iter()) {
                match ask {
                    // The newest set, waited for since the first of them.
                    Ask::Set(set, at) => {
                        let first = wanted.as_ref().map_or(at, |(_, was)| (*was).min(at));
                        wanted = Some((set, first));
                    }
                    Ask::Watched(reply) => replies.push(reply),
                }
            }
            if let Some((wanted, at)) = wanted {
                self.apply(&wanted, at);
            }
            if self.gone.load(Ordering::Relaxed) {
                return;
            }
            for reply in replies {
                let _ = reply.send(self.folders.values().cloned().collect());
            }
        }
    }

    /// Watches exactly `wanted`, asked for at `at`. A folder goes into
    /// `published` before its watch starts, so nothing heard as it starts is
    /// dropped, and comes out if it couldn't be watched.
    fn apply(&mut self, wanted: &HashSet<String>, at: Instant) {
        let gone: Vec<PathBuf> = self
            .folders
            .iter()
            .filter(|(_, asked)| !wanted.contains(*asked))
            .map(|(real, _)| real.clone())
            .collect();
        for real in gone {
            if self.gone.load(Ordering::Relaxed) {
                return;
            }
            let _ = self.watcher.unwatch(&real);
            self.folders.remove(&real);
            publish(&self.published, |shared| {
                shared.remove(&real);
            });
        }
        for asked in wanted {
            if self.gone.load(Ordering::Relaxed) {
                return;
            }
            if self.folders.values().any(|a| a == asked) {
                continue;
            }
            let (folders, published, watcher) = (&self.folders, &self.published, &mut self.watcher);
            let watched =
                threadbear_core::open_policy::with_local_path(Path::new(asked), |local| {
                    #[cfg(windows)]
                    let real = local.to_path_buf();
                    #[cfg(not(windows))]
                    let real = std::fs::canonicalize(local)?;
                    // Already watched as another spelling (a link to it):
                    // that one keeps it, rather than the two taking turns.
                    if folders.contains_key(&real) {
                        return Ok(None);
                    }
                    publish(published, |shared| {
                        shared.insert(real.clone(), asked.clone());
                    });
                    slow_start();
                    if let Err(e) = watcher.watch(&real, RecursiveMode::NonRecursive) {
                        publish(published, |shared| {
                            shared.remove(&real);
                        });
                        return Err(std::io::Error::other(e));
                    }
                    Ok(Some(real))
                });
            match watched {
                Ok(Some(real)) => {
                    self.folders.insert(real, asked.clone());
                    if at.elapsed() >= LATE {
                        let _ = self.started.send(Heard::Started(asked.clone()));
                    }
                }
                Ok(None) => {}
                Err(_) => self.missed.store(true, Ordering::Relaxed),
            }
        }
    }
}

/// How long each watch takes to start, scripted (`slow-folder-watch`), in ms.
#[cfg(feature = "automation")]
static SLOW_START_MS: std::sync::atomic::AtomicU64 = std::sync::atomic::AtomicU64::new(0);

#[cfg(feature = "automation")]
pub(crate) fn slow_starts(seconds: f64) {
    SLOW_START_MS.store(
        (seconds * 1000.) as u64,
        std::sync::atomic::Ordering::Relaxed,
    );
}

/// A busy file events service, scripted: FSEventStreamStart waits on it.
fn slow_start() {
    #[cfg(feature = "automation")]
    std::thread::sleep(std::time::Duration::from_millis(
        SLOW_START_MS.load(std::sync::atomic::Ordering::Relaxed),
    ));
}
