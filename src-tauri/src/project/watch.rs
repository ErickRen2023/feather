//! Treat events as hints. Coalesce paths here and let the workbench re-stat
//! them, including after a replace-by-rename or an out-of-order remove.
use super::{Root, IGNORED};
use crate::i18n::tr;
use notify::{Config, RecommendedWatcher, RecursiveMode, Watcher};
use serde::Serialize;
use std::{
    collections::BTreeSet,
    sync::{Arc, Condvar, Mutex},
    time::{Duration, Instant},
};

#[derive(Default, Serialize)]
pub struct Changes {
    paths: BTreeSet<String>,
    full: bool,
    git: bool,
    #[serde(skip)]
    closed: bool,
}

#[derive(Default)]
struct Queue {
    changes: Mutex<Changes>,
    ready: Condvar,
}

pub(crate) struct Live {
    _watcher: RecommendedWatcher,
    queue: Arc<Queue>,
}

// Buffer notifications during the initial enumeration and webview startup.
// Leave the previous workspace running until opening this one succeeds.
pub(crate) fn snapshot(root: &Root) -> Result<(super::Snapshot, Option<Live>), String> {
    let live = Live::start(root).ok();
    Ok((root.list()?, live))
}

impl Drop for Live {
    fn drop(&mut self) {
        self.queue.changes.lock().unwrap().closed = true;
        self.queue.ready.notify_all();
    }
}

impl Live {
    fn start(root: &Root) -> Result<Self, String> {
        let queue = Arc::new(Queue::default());
        let pending = queue.clone();
        let base = root.path.clone();
        let single = root.single.clone();
        let config = Config::default()
            .with_follow_symlinks(false)
            .with_fsevent_latency(Duration::from_millis(60));
        let mut watcher = RecommendedWatcher::new(
            move |result: notify::Result<notify::Event>| {
                let mut updates = pending.changes.lock().unwrap();
                match result {
                    Ok(e) if e.kind.is_access() => return,
                    Ok(e) if !e.need_rescan() && !e.paths.is_empty() => {
                        for path in e.paths {
                            let Some(rel) = path.strip_prefix(&base).ok().and_then(|p| p.to_str())
                            else {
                                continue;
                            };
                            let rel = rel.replace('\\', "/");
                            if single.as_ref().is_some_and(|s| s != &rel) {
                                continue;
                            }
                            if rel == ".git"
                                || rel == ".git/HEAD"
                                || rel == ".git/index"
                                || rel.starts_with(".git/refs/heads/")
                            {
                                updates.git = true;
                                continue;
                            }
                            if rel
                                .split('/')
                                .any(|p| IGNORED.contains(&p) || p.eq_ignore_ascii_case(".git"))
                            {
                                continue;
                            }
                            if rel.is_empty() || updates.paths.len() >= 1024 {
                                updates.full = true;
                            }
                            if !updates.full {
                                updates.paths.insert(rel);
                            }
                        }
                    }
                    _ => updates.full = true,
                }
                if updates.full || updates.git || !updates.paths.is_empty() {
                    pending.ready.notify_one();
                }
            },
            config,
        )
        .map_err(|e| e.to_string())?;
        let mode = if root.single.is_some() {
            RecursiveMode::NonRecursive
        } else {
            RecursiveMode::Recursive
        };
        watcher.watch(&root.path, mode).map_err(|e| e.to_string())?;
        Ok(Self {
            _watcher: watcher,
            queue,
        })
    }
}

#[derive(Default)]
pub struct Service(Mutex<(u64, Option<Live>)>);
impl Service {
    pub fn reset(&self, id: u64) {
        self.install(id, None);
    }
    pub(crate) fn install(&self, id: u64, live: Option<Live>) {
        *self.0.lock().unwrap() = (id, live);
    }
    fn start(&self, root: &Root) -> Result<Arc<Queue>, String> {
        let mut current = self.0.lock().unwrap();
        if root.id != current.0 {
            return Err(tr("project.changed").into());
        }
        if current.1.is_none() {
            current.1 = Some(Live::start(root)?);
        }
        Ok(current.1.as_ref().unwrap().queue.clone())
    }
    pub fn next(&self, root: &Root) -> Result<Changes, String> {
        let queue = self.start(root)?;
        // A single outstanding long poll. The bounded window also delivers a
        // batch under sustained writes, without a timer waking an idle editor.
        let mut changes = queue.changes.lock().unwrap();
        while !changes.closed && !changes.full && !changes.git && changes.paths.is_empty() {
            changes = queue.ready.wait(changes).unwrap();
        }
        let deadline = Instant::now() + Duration::from_millis(90);
        while !changes.closed && Instant::now() < deadline {
            changes = queue
                .ready
                .wait_timeout(changes, deadline.saturating_duration_since(Instant::now()))
                .unwrap()
                .0;
        }
        if changes.closed {
            return Err(tr("project.changed").into());
        }
        Ok(std::mem::take(&mut changes))
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::{fs, sync::mpsc};
    #[test]
    fn observes_atomic_replace_and_releases_waiters_on_close() {
        let dir = tempfile::tempdir().unwrap();
        fs::write(dir.path().join("one.txt"), "old").unwrap();
        let root = Root::new(dir.path().join("one.txt"), true).unwrap();
        let service = Arc::new(Service::default());
        service.reset(root.id);
        service.start(&root).unwrap();
        let (tx, rx) = mpsc::channel();
        let watch = service.clone();
        let file = root.clone();
        let waiter = std::thread::spawn(move || {
            while let Ok(c) = watch.next(&file) {
                if tx.send(c).is_err() {
                    break;
                }
            }
        });
        fs::write(dir.path().join("sibling"), "irrelevant").unwrap();
        root.save("one.txt", Some("old"), "new").unwrap();
        let received = rx.recv_timeout(Duration::from_secs(5));
        service.reset(0);
        waiter.join().unwrap();
        let changes = received.unwrap();
        assert_eq!(changes.paths, BTreeSet::from(["one.txt".to_owned()]));
        assert!(service.next(&root).is_err());
        assert!(rx.recv_timeout(Duration::from_millis(500)).is_err());
    }
}
