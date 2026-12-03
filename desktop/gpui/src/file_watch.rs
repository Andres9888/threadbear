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
// shortcuts.json's folder (hang-watch.feature).
use gpui_kit::*;
use notify::{RecursiveMode, Watcher as _};
use std::collections::{HashMap, HashSet};
use std::path::{Path, PathBuf};
use std::sync::{mpsc, Arc, Mutex};

/// A watch on some folders, telling its owner which of them changed.
pub(crate) struct FolderWatch {
    /// To the watcher's thread, which ends (dropping the watcher there) when this goes.
    asks: mpsc::Sender<Ask>,
    /// Each folder watched, by its real path (what the system reports, after
    /// symlinks: /tmp is /private/tmp on the Mac) to the path it was asked for.
    /// Written only by the watcher's thread, never held across a watch.
    folders: Arc<Mutex<HashMap<PathBuf, String>>>,
    _task: Task<()>,
}

enum Ask {
    /// Watch exactly these.
    Set(HashSet<String>),
    /// Say what's watched once everything asked before has been done.
    Watched(futures::channel::oneshot::Sender<HashSet<String>>),
}

impl FolderWatch {
    /// A watch that calls `changed` on its owner with the folders (as they
    /// were asked for) something happened in, or to, and the paths the system
    /// named (real ones), for a watch on one file in its folder to pick out.
    pub(crate) fn new<T: 'static>(
        cx: &mut Context<T>,
        changed: impl Fn(&mut T, Vec<String>, Vec<PathBuf>, &mut Context<T>) + 'static,
    ) -> Option<Self> {
        let folders: Arc<Mutex<HashMap<PathBuf, String>>> = Arc::default();
        let (tx, mut rx) = tokio::sync::mpsc::unbounded_channel::<Vec<PathBuf>>();
        // Making one starts nothing yet (no stream on the Mac): only `watch` waits.
        let watcher = notify::recommended_watcher(move |event: notify::Result<notify::Event>| {
            if let Ok(event) = event {
                // Nothing to hear in a file being read.
                if !matches!(event.kind, notify::EventKind::Access(_)) {
                    let _ = tx.send(event.paths);
                }
            }
        })
        .ok()?;
        let (asks, asked) = mpsc::channel::<Ask>();
        let published = folders.clone();
        std::thread::Builder::new()
            .name("folder watch".into())
            .spawn(move || run(watcher, asked, published))
            .ok()?;
        let lookup = folders.clone();
        let task = cx.spawn(async move |this, cx| {
            while let Some(paths) = rx.recv().await {
                let touched: Vec<String> = {
                    let Ok(folders) = lookup.lock() else { continue };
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
                    out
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
            folders,
            _task: task,
        })
    }

    /// Watches exactly `wanted`: new ones start, ones no longer wanted stop,
    /// on the watcher's thread, so this never waits.
    pub(crate) fn set(&mut self, wanted: &HashSet<String>) {
        let _ = self.asks.send(Ask::Set(wanted.clone()));
    }

    /// The folders watched, as they were asked for, once every `set` before
    /// this has been done: empty if none could be (or the watcher has gone).
    pub(crate) fn watched(&self) -> impl std::future::Future<Output = HashSet<String>> {
        let (tx, rx) = futures::channel::oneshot::channel();
        let _ = self.asks.send(Ask::Watched(tx));
        async move { rx.await.unwrap_or_default() }
    }

    /// The folders watched now, as they were asked for: a `set` still being
    /// done on the watcher's thread isn't in it yet.
    pub(crate) fn watching(&self) -> HashSet<String> {
        self.folders
            .lock()
            .map(|f| f.values().cloned().collect())
            .unwrap_or_default()
    }
}

/// The watcher's thread: does each ask in turn, and drops the watcher (which
/// waits on the system too) here once its FolderWatch has gone. Sets that
/// queued up while one was slow are done as the newest of them.
fn run(
    mut watcher: notify::RecommendedWatcher,
    asked: mpsc::Receiver<Ask>,
    published: Arc<Mutex<HashMap<PathBuf, String>>>,
) {
    let mut folders: HashMap<PathBuf, String> = HashMap::new();
    while let Ok(ask) = asked.recv() {
        let mut wanted = None;
        let mut replies = Vec::new();
        for ask in std::iter::once(ask).chain(asked.try_iter()) {
            match ask {
                Ask::Set(set) => wanted = Some(set),
                Ask::Watched(reply) => replies.push(reply),
            }
        }
        if let Some(wanted) = wanted {
            apply(&mut watcher, &mut folders, &wanted);
            if let Ok(mut shared) = published.lock() {
                shared.clone_from(&folders);
            }
        }
        for reply in replies {
            let _ = reply.send(folders.values().cloned().collect());
        }
    }
}

fn apply(
    watcher: &mut notify::RecommendedWatcher,
    folders: &mut HashMap<PathBuf, String>,
    wanted: &HashSet<String>,
) {
    let gone: Vec<PathBuf> = folders
        .iter()
        .filter(|(_, asked)| !wanted.contains(*asked))
        .map(|(real, _)| real.clone())
        .collect();
    for real in gone {
        let _ = watcher.unwatch(&real);
        folders.remove(&real);
    }
    for asked in wanted {
        if folders.values().any(|a| a == asked) {
            continue;
        }
        let watched = threadbear_core::open_policy::with_local_path(Path::new(asked), |local| {
            #[cfg(windows)]
            let real = local.to_path_buf();
            #[cfg(not(windows))]
            let real = std::fs::canonicalize(local)?;
            slow_start();
            watcher
                .watch(&real, RecursiveMode::NonRecursive)
                .map_err(std::io::Error::other)?;
            Ok(real)
        });
        if let Ok(real) = watched {
            folders.insert(real, asked.clone());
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
