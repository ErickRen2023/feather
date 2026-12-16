//! Git operations scoped to the folder selected in the OS file picker.
//! The webview sends typed requests, never a shell command or arbitrary flags.
use crate::project::Root;
use serde::{Deserialize, Serialize};
use std::{
    path::Path,
    process::{Command, Stdio},
    sync::Mutex,
};

static WRITER: Mutex<()> = Mutex::new(());
type Result<T> = std::result::Result<T, String>;

#[derive(Deserialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum Request {
    Status,
    Init,
    Branches,
    Branch {
        action: BranchAction,
        name: String,
        current: String,
        head: String,
    },
    Stage {
        paths: Vec<String>,
    },
    Unstage {
        paths: Vec<String>,
    },
    Diff {
        path: String,
        mode: DiffMode,
        revision: Option<String>,
    },
    Commit {
        paths: Vec<String>,
        message: String,
        amend: bool,
        head: String,
        staged: bool,
    },
    Auto {
        files: Vec<Saved>,
        message: Option<String>,
    },
    Resolve {
        path: String,
        original: Option<String>,
        result: Option<String>,
        stages: Vec<String>,
    },
    Log,
    Files {
        revision: String,
    },
}

#[derive(Deserialize, PartialEq)]
#[serde(rename_all = "camelCase")]
pub enum BranchAction {
    Create,
    Switch,
    Merge,
}

#[derive(Deserialize)]
pub struct Saved {
    path: String,
    text: String,
}
#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
pub enum DiffMode {
    Working,
    Staged,
    All,
    Conflict,
    Revision,
}
#[derive(Serialize)]
#[serde(untagged)]
pub enum Reply {
    Status(Status),
    Diff(Diff),
    Log(Vec<Commit>),
    Files(Vec<String>),
    Done(String),
}
#[derive(Serialize, Default, Debug)]
pub struct Status {
    initialized: bool,
    branch: String,
    head: String,
    last: String,
    operation: String,
    changes: Vec<Change>,
}
#[derive(Serialize, Debug)]
struct Change {
    path: String,
    x: String,
    y: String,
    conflict: bool,
}
#[derive(Serialize, Default)]
pub struct Diff {
    left: Option<String>,
    right: Option<String>,
    base: Option<String>,
    work: Option<String>,
    stages: Vec<String>,
}
#[derive(Serialize)]
pub struct Commit {
    hash: String,
    author: String,
    time: String,
    subject: String,
}

struct Repo<'a> {
    dir: &'a Path,
    root: &'a Root,
}
impl Repo<'_> {
    fn exec(&self, args: &[&str]) -> Result<String> {
        let output = Command::new("git")
            .current_dir(self.dir)
            .args([
                "--no-pager",
                "--literal-pathspecs",
                "-c",
                "color.ui=false",
                "-c",
                "core.fsmonitor=false",
            ])
            .args(args)
            .env_remove("GIT_DIR")
            .env_remove("GIT_WORK_TREE")
            .env_remove("GIT_INDEX_FILE")
            .env("GIT_TERMINAL_PROMPT", "0")
            .env("GIT_EDITOR", "true")
            .env("LC_ALL", "C")
            .stdin(Stdio::null())
            .output()
            .map_err(|e| format!("无法运行 Git，请检查安装。{e}"))?;
        if !output.status.success() {
            let err = String::from_utf8_lossy(&output.stderr);
            let detail = if err.trim().is_empty() {
                String::from_utf8_lossy(&output.stdout)
            } else {
                err
            };
            return Err(detail.trim().chars().take(3000).collect());
        }
        String::from_utf8(output.stdout).map_err(|_| "Git 返回了非 UTF-8 内容".into())
    }
    fn path_args(&self, flags: &[&str], paths: &[String]) -> Result<String> {
        if paths.is_empty() {
            return Err("请选择要操作的文件".into());
        }
        let mut args = flags.to_vec();
        args.push("--");
        for path in paths {
            self.file(path)?;
            args.push(path);
        }
        self.exec(&args)
    }
    fn file(&self, path: &str) -> Result<()> {
        let file = self.root.resolve(path)?;
        if file.exists() && !file.is_file() {
            return Err(format!("{path} 不是普通文件"));
        }
        Ok(())
    }
    fn disk(&self, path: &str) -> Result<Option<String>> {
        if self
            .root
            .resolve(path)?
            .try_exists()
            .map_err(|e| e.to_string())?
        {
            Ok(Some(self.root.read(path)?))
        } else {
            Ok(None)
        }
    }
    fn head(&self) -> String {
        self.exec(&["rev-parse", "--verify", "HEAD"])
            .unwrap_or_default()
            .trim()
            .into()
    }
    fn operation(&self) -> String {
        for (file, op) in [
            ("MERGE_HEAD", "merge"),
            ("rebase-merge", "rebase"),
            ("rebase-apply", "rebase"),
            ("CHERRY_PICK_HEAD", "cherry-pick"),
            ("REVERT_HEAD", "revert"),
        ] {
            if let Ok(p) = self.exec(&["rev-parse", "--git-path", file]) {
                if self.dir.join(p.trim()).exists() {
                    return op.into();
                }
            }
        }
        String::new()
    }
    fn changes(&self) -> Result<Vec<Change>> {
        let status = self.exec(&[
            "--no-optional-locks",
            "status",
            "--porcelain=v1",
            "-z",
            "--no-renames",
            "--untracked-files=all",
        ])?;
        let mut list = vec![];
        for row in status.split_terminator('\0') {
            if row.len() < 4 || !row.is_char_boundary(3) {
                return Err("无法解析 Git 状态".into());
            }
            let path = &row[3..];
            if self.file(path).is_err() {
                continue;
            }
            let code = &row[..2];
            list.push(Change {
                path: path.into(),
                x: row[..1].into(),
                y: row[1..2].into(),
                conflict: code.contains('U') || matches!(code, "AA" | "DD"),
            });
        }
        Ok(list)
    }
    fn status(&self) -> Result<Status> {
        let changes = self.changes()?;
        let head = self.head();
        let branch = self
            .exec(&["symbolic-ref", "--short", "HEAD"])
            .unwrap_or_else(|_| head.chars().take(8).collect())
            .trim()
            .into();
        let last = if head.is_empty() {
            String::new()
        } else {
            self.exec(&["log", "-1", "--format=%B", "HEAD"])?
                .trim_end()
                .into()
        };
        Ok(Status {
            initialized: true,
            branch,
            head,
            last,
            operation: self.operation(),
            changes,
        })
    }
    fn stages(&self, path: &str) -> Result<Vec<String>> {
        let data = self.exec(&["ls-files", "--stage", "-z", "--", path])?;
        let mut stages = vec![String::new(); 4];
        for row in data.split_terminator('\0') {
            let fields: Vec<_> = row
                .split_once('\t')
                .ok_or("暂存区格式异常")?
                .0
                .split_whitespace()
                .collect();
            if let [_, hash, stage] = fields.as_slice() {
                let n: usize = stage.parse().map_err(|_| "暂存区格式异常")?;
                if n < 4 {
                    stages[n] = hash.to_string()
                }
            }
        }
        Ok(stages)
    }
    fn blob(&self, id: &str) -> Result<Option<String>> {
        if id.is_empty() {
            return Ok(None);
        }
        let size = self.exec(&["cat-file", "-s", id])?;
        if size.trim().parse::<usize>().unwrap_or(usize::MAX) > 5 * 1024 * 1024 {
            return Err("只支持比较 5 MB 以内的文本文件".into());
        }
        let text = self.exec(&["cat-file", "blob", id])?;
        if text.contains('\0') {
            return Err("无法显示二进制文件".into());
        }
        Ok(Some(text))
    }
    fn at(&self, revision: &str, path: &str) -> Result<Option<String>> {
        if revision.is_empty() {
            return Ok(None);
        }
        let row = self.exec(&["ls-tree", "-z", revision, "--", path])?;
        let id = row
            .split_once('\t')
            .and_then(|(info, _)| info.split_whitespace().nth(2))
            .unwrap_or("");
        self.blob(id)
    }
    fn revision(&self, id: &str) -> Result<()> {
        if !matches!(id.len(), 40 | 64) || !id.bytes().all(|b| b.is_ascii_hexdigit()) {
            return Err("提交 ID 无效".into());
        }
        self.exec(&["merge-base", "--is-ancestor", id, "HEAD"])
            .map_err(|_| "提交不在当前分支的历史中".to_string())?;
        Ok(())
    }
    fn diff(&self, path: &str, mode: DiffMode, revision: Option<String>) -> Result<Diff> {
        self.file(path)?;
        let mut d = Diff::default();
        match mode {
            DiffMode::Conflict => {
                d.stages = self.stages(path)?;
                if d.stages[1..].iter().all(String::is_empty) {
                    return Err("该文件不再存在冲突，请刷新".into());
                }
                d.base = self.blob(&d.stages[1])?;
                d.left = self.blob(&d.stages[2])?;
                d.right = self.blob(&d.stages[3])?;
                d.work = self.disk(path)?;
            }
            DiffMode::Revision => {
                let id = revision.ok_or("未指定提交")?;
                self.revision(&id)?;
                let parent = self.exec(&["rev-list", "--parents", "-1", &id])?;
                d.left = self.at(parent.split_whitespace().nth(1).unwrap_or(""), path)?;
                d.right = self.at(&id, path)?;
            }
            DiffMode::Working => {
                d.left = self.blob(&self.stages(path)?[0])?;
                d.right = self.disk(path)?;
            }
            DiffMode::Staged => {
                d.left = self.at(&self.head(), path)?;
                d.right = self.blob(&self.stages(path)?[0])?;
            }
            DiffMode::All => {
                d.left = self.at(&self.head(), path)?;
                d.right = self.disk(path)?;
            }
        }
        Ok(d)
    }
    fn branches(&self) -> Result<Vec<String>> {
        let refs = self.exec(&["for-each-ref", "--format=%(refname:strip=2)", "refs/heads/"])?;
        Ok(refs.lines().map(String::from).collect())
    }
    fn branch(
        &self,
        action: BranchAction,
        name: &str,
        current: &str,
        head: &str,
    ) -> Result<String> {
        if name.is_empty()
            || name == "HEAD"
            || name.starts_with('-')
            || name == current
            || self
                .exec(&["check-ref-format", &format!("refs/heads/{name}")])
                .is_err()
        {
            return Err("请选择另一个有效的本地分支名".into());
        }
        let state = self.status()?;
        if head.is_empty() || head != state.head || state.branch != current {
            return Err("当前分支或提交已改变，请刷新后再试".into());
        }
        if !state.operation.is_empty() {
            return Err("请先完成正在进行的 Git 操作".into());
        }
        if action != BranchAction::Create {
            if !self.branches()?.iter().any(|item| item == name) {
                return Err("找不到本地分支，请刷新后再试".into());
            }
            if !self
                .exec(&["status", "--porcelain=v1", "-z", "--untracked-files=normal"])?
                .is_empty()
            {
                return Err("工作区有更改，请先提交或移走这些文件".into());
            }
        }
        match action {
            BranchAction::Create => {
                self.exec(&["switch", "--no-overwrite-ignore", "-c", name])?;
            }
            BranchAction::Switch => {
                self.exec(&["switch", "--no-overwrite-ignore", "--no-guess", name])?;
            }
            BranchAction::Merge => {
                if let Err(e) = self.exec(&[
                    "merge",
                    "--no-overwrite-ignore",
                    "--no-edit",
                    &format!("refs/heads/{name}"),
                ]) {
                    if self.exec(&["ls-files", "-u", "-z"])?.is_empty() {
                        return Err(e);
                    }
                    return Ok("conflict".into());
                }
            }
        }
        Ok(self.head())
    }
    fn stage(&self, paths: &[String]) -> Result<()> {
        self.path_args(&["add", "-A"], paths)?;
        Ok(())
    }
    fn commit(
        &self,
        paths: &[String],
        message: &str,
        amend: bool,
        head: &str,
        staged: bool,
    ) -> Result<String> {
        if self.head() != head {
            return Err("HEAD 已改变，请刷新后重新检查提交".into());
        }
        if message.trim().is_empty() {
            return Err("请输入提交说明".into());
        }
        let operation = self.operation();
        if !operation.is_empty() && (operation != "merge" || !staged || amend) {
            return Err("仓库正在执行其他操作，请先完成该操作。合并时请提交暂存区。".into());
        }
        if !self.exec(&["ls-files", "-u", "-z"])?.is_empty() {
            return Err("请先解决全部冲突".into());
        }
        let mut args = vec!["commit", "-m", message];
        if amend {
            if head.is_empty() {
                return Err("没有可修订的提交".into());
            }
            args.push("--amend");
        }
        if staged {
            self.exec(&args)?;
        } else {
            // Include only the checked working files. Keep unrelated staged changes intact.
            args.push("--only");
            if paths.is_empty() && amend {
                self.exec(&args)?;
            } else {
                self.stage(paths)?;
                self.path_args(&args, paths)?;
            }
        }
        Ok(self.head())
    }
    fn automatic(&self, files: Vec<Saved>, message: Option<String>) -> Result<String> {
        let status = self.status()?;
        if !status.operation.is_empty() || status.changes.iter().any(|c| c.conflict) {
            return Err("合并、变基或冲突期间已暂停自动 Git 操作".into());
        }
        let mut paths = Vec::new();
        for file in files {
            if !status.changes.iter().any(|c| c.path == file.path) {
                continue;
            }
            if self.disk(&file.path)?.as_deref() != Some(&file.text) {
                return Err(format!("{} 已在磁盘改变，跳过自动 Git 操作", file.path));
            }
            paths.push(file.path)
        }
        if paths.is_empty() {
            return Ok(String::new());
        }
        if let Some(msg) = message {
            self.commit(&paths, &msg, false, &status.head, false)
        } else {
            self.stage(&paths)?;
            Ok(String::new())
        }
    }
    fn resolve(
        &self,
        path: String,
        original: Option<String>,
        result: Option<String>,
        stages: Vec<String>,
    ) -> Result<()> {
        self.file(&path)?;
        if stages.len() != 4
            || stages[1..].iter().all(String::is_empty)
            || self.stages(&path)? != stages
        {
            return Err("冲突版本已变化，请重新加载".into());
        }
        if self.disk(&path)? != original {
            return Err("文件已在外部修改，请重新比较".into());
        }
        if let Some(text) = result {
            if text.lines().any(|line| {
                let head = line.split(' ').next().unwrap_or_default();
                head.len() >= 7
                    && (head.bytes().all(|c| c == b'<') || head.bytes().all(|c| c == b'>'))
            }) {
                return Err("仍有未解决的冲突标记".into());
            }
            self.root.save(&path, original.as_deref(), &text)?;
        } else if stages[2].is_empty() || stages[3].is_empty() {
            if original.is_some() {
                std::fs::remove_file(self.root.resolve(&path)?).map_err(|e| e.to_string())?;
            }
        } else {
            return Err("不能删除双方均保留的文件".into());
        }
        self.stage(&[path])
    }
}

pub fn run(root: &Root, request: Request) -> Result<Reply> {
    let repo = Repo {
        dir: root.directory()?,
        root,
    };
    let _guard = WRITER.lock().map_err(|_| "Git 任务失败")?;
    let git = repo.dir.join(".git");
    if git.is_symlink() {
        return Err("不支持符号链接的 .git 目录".into());
    }
    if !git.exists() {
        if matches!(request, Request::Init) {
            if repo.exec(&["rev-parse", "--show-toplevel"]).is_ok() {
                return Err("请打开上级 Git 仓库的根目录".into());
            }
            repo.exec(&["init"])?;
        } else if matches!(request, Request::Status) {
            repo.exec(&["--version"])?;
            return Ok(Reply::Status(Status::default()));
        } else {
            return Err("请打开 Git 仓库根目录".into());
        }
    }
    if !repo
        .exec(&["rev-parse", "--show-prefix"])?
        .trim()
        .is_empty()
    {
        return Err("请打开 Git 仓库根目录".into());
    }
    let done = match request {
        Request::Init | Request::Status => return repo.status().map(Reply::Status),
        Request::Branches => return repo.branches().map(Reply::Files),
        Request::Branch {
            action,
            name,
            current,
            head,
        } => repo.branch(action, &name, &current, &head)?,
        Request::Stage { paths } => {
            let changes = repo.changes()?;
            if changes
                .iter()
                .any(|c| c.conflict && paths.contains(&c.path))
            {
                return Err("请使用冲突编辑器解决冲突".into());
            }
            repo.stage(&paths)?;
            String::new()
        }
        Request::Unstage { paths } => {
            if !repo.exec(&["ls-files", "-u", "-z"])?.is_empty() {
                return Err("请先解决冲突，再取消暂存".into());
            }
            if repo.head().is_empty() {
                repo.path_args(&["rm", "--cached", "-f"], &paths)?;
            } else {
                repo.path_args(&["reset", "-q", "HEAD"], &paths)?;
            }
            String::new()
        }
        Request::Diff {
            path,
            mode,
            revision,
        } => return repo.diff(&path, mode, revision).map(Reply::Diff),
        Request::Commit {
            paths,
            message,
            amend,
            head,
            staged,
        } => {
            if staged {
                let listed =
                    repo.exec(&["diff", "--cached", "--name-only", "--no-renames", "-z"])?;
                let actual = listed
                    .split_terminator('\0')
                    .collect::<std::collections::HashSet<_>>();
                if actual != paths.iter().map(String::as_str).collect() {
                    return Err("暂存区文件已发生变化或包含未显示的文件，请刷新后检查".into());
                }
            }
            repo.commit(&paths, &message, amend, &head, staged)?
        }
        Request::Auto { files, message } => repo.automatic(files, message)?,
        Request::Resolve {
            path,
            original,
            result,
            stages,
        } => {
            repo.resolve(path, original, result, stages)?;
            String::new()
        }
        Request::Log => {
            if repo.head().is_empty() {
                return Ok(Reply::Log(vec![]));
            }
            let out = repo.exec(&["log", "-40", "--format=%H%x00%an%x00%as%x00%s", "-z"])?;
            let rows = out
                .split_terminator('\0')
                .collect::<Vec<_>>()
                .as_chunks::<4>()
                .0
                .iter()
                .map(|v| Commit {
                    hash: v[0].into(),
                    author: v[1].into(),
                    time: v[2].into(),
                    subject: v[3].into(),
                })
                .collect();
            return Ok(Reply::Log(rows));
        }
        Request::Files { revision } => {
            repo.revision(&revision)?;
            let parents = repo.exec(&["rev-list", "--parents", "-1", &revision])?;
            let mut args = vec![
                "diff-tree",
                "-r",
                "--no-commit-id",
                "--root",
                "--name-only",
                "--no-renames",
                "-z",
            ];
            if let Some(parent) = parents.split_whitespace().nth(1) {
                args.push(parent)
            }
            args.push(&revision);
            let out = repo.exec(&args)?;
            return Ok(Reply::Files(
                out.split_terminator('\0')
                    .filter(|s| repo.file(s).is_ok())
                    .map(String::from)
                    .collect(),
            ));
        }
    };
    Ok(Reply::Done(done))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;
    use tempfile::TempDir;
    fn repository() -> (TempDir, Root) {
        let d = tempfile::tempdir().unwrap();
        let root = Root::new(d.path().to_owned(), false).unwrap();
        run(&root, Request::Init).unwrap();
        let repo = Repo {
            dir: d.path(),
            root: &root,
        };
        repo.exec(&["config", "user.name", "Feather Test"]).unwrap();
        repo.exec(&["config", "user.email", "feather@example.invalid"])
            .unwrap();
        repo.exec(&["config", "commit.gpgSign", "false"]).unwrap();
        repo.exec(&["config", "core.hooksPath", "/dev/null"])
            .unwrap();
        (d, root)
    }
    fn write(repo: &Repo, path: &str, value: &str) {
        fs::write(repo.dir.join(path), value).unwrap()
    }
    #[test]
    fn automatic_commit_is_limited_to_editor_files_and_amend_keeps_unrelated_index() {
        let (d, root) = repository();
        let r = Repo {
            dir: d.path(),
            root: &root,
        };
        write(&r, "keep", "unrelated");
        write(&r, "-测 [1].ts", "a");
        r.stage(&["keep".into()]).unwrap();
        let auto = |value: &str| {
            run(
                &root,
                Request::Auto {
                    files: vec![Saved {
                        path: "-测 [1].ts".into(),
                        text: value.into(),
                    }],
                    message: Some("Auto".into()),
                },
            )
        };
        assert!(auto("stale").is_err());
        auto("a").unwrap();
        let old = r.head();
        assert_eq!(
            r.exec(&["diff", "--cached", "--name-only"]).unwrap().trim(),
            "keep"
        );
        assert!(r.at(&old, "keep").unwrap().is_none());
        assert_eq!(r.at(&old, "-测 [1].ts").unwrap().as_deref(), Some("a"));
        write(&r, "-测 [1].ts", "b");
        let new = r
            .commit(&["-测 [1].ts".into()], "revised", true, &old, false)
            .unwrap();
        assert_ne!(new, old);
        assert_eq!(r.at(&new, "-测 [1].ts").unwrap().as_deref(), Some("b"));
        assert_eq!(
            r.exec(&["rev-list", "--count", "HEAD"]).unwrap().trim(),
            "1"
        );
        assert!(r.commit(&[], "stale", true, &old, false).is_err());
        r.commit(&[], "message only", true, &new, false).unwrap();
        assert_eq!(
            r.exec(&["diff", "--cached", "--name-only"]).unwrap().trim(),
            "keep"
        );
        r.commit(&[], "index", false, &r.head(), true).unwrap();
        assert!(r.changes().unwrap().is_empty());
    }
    #[test]
    fn comparisons_distinguish_head_index_and_disk_including_deletion() {
        let (d, root) = repository();
        let r = Repo {
            dir: d.path(),
            root: &root,
        };
        let path = "foo.ts";
        let paths = vec![path.to_string()];
        write(&r, path, "new");
        r.stage(&paths).unwrap();
        run(
            &root,
            Request::Unstage {
                paths: paths.clone(),
            },
        )
        .unwrap();
        assert_eq!(r.changes().unwrap()[0].x, "?");
        r.commit(&paths, "first", false, "", false).unwrap();
        write(&r, path, "index");
        r.stage(&paths).unwrap();
        write(&r, path, "work");
        let diff = r.diff(path, DiffMode::Working, None).unwrap();
        assert_eq!(
            (diff.left.as_deref(), diff.right.as_deref()),
            (Some("index"), Some("work"))
        );
        let diff = r.diff(path, DiffMode::Staged, None).unwrap();
        assert_eq!(
            (diff.left.as_deref(), diff.right.as_deref()),
            (Some("new"), Some("index"))
        );
        run(
            &root,
            Request::Unstage {
                paths: paths.clone(),
            },
        )
        .unwrap();
        fs::remove_file(d.path().join(path)).unwrap();
        assert!(r.diff(path, DiffMode::All, None).unwrap().right.is_none());
        let rev = r
            .commit(&paths, "removed", false, &r.head(), false)
            .unwrap();
        let diff = r.diff(path, DiffMode::Revision, Some(rev)).unwrap();
        assert_eq!(diff.left.as_deref(), Some("new"));
        assert!(diff.right.is_none());
    }
    #[test]
    fn conflict_resolution_checks_versions_and_keeps_both_parents() {
        let (d, root) = repository();
        let r = Repo {
            dir: d.path(),
            root: &root,
        };
        let path = "same";
        let paths = vec![path.to_string()];
        write(&r, path, "base\n");
        let base = r.commit(&paths, "base", false, "", false).unwrap();
        r.exec(&["checkout", "-b", "incoming"]).unwrap();
        write(&r, path, "theirs\n");
        r.commit(&paths, "right", false, &base, false).unwrap();
        r.exec(&["checkout", "-b", "ours", &base]).unwrap();
        write(&r, path, "ours\n");
        let head = r.commit(&paths, "left", false, &base, false).unwrap();
        assert!(r.exec(&["merge", "incoming"]).is_err());
        assert!(r.status().unwrap().changes[0].conflict);
        assert!(r.automatic(vec![], None).is_err());
        let diff = r.diff(path, DiffMode::Conflict, None).unwrap();
        assert_eq!(diff.base.as_deref(), Some("base\n"));
        assert_eq!(diff.left.as_deref(), Some("ours\n"));
        assert_eq!(diff.right.as_deref(), Some("theirs\n"));
        assert!(r
            .resolve(
                path.into(),
                diff.work.clone(),
                diff.work.clone(),
                diff.stages.clone()
            )
            .is_err());
        assert!(r
            .resolve(path.into(), None, Some("lost".into()), diff.stages.clone())
            .is_err());
        r.resolve(path.into(), diff.work, Some("both\n".into()), diff.stages)
            .unwrap();
        r.commit(&[], "merge", false, &head, true).unwrap();
        assert_eq!(
            r.exec(&["rev-list", "--parents", "-1", "HEAD"])
                .unwrap()
                .split_whitespace()
                .count(),
            3
        );
        assert_eq!(r.disk(path).unwrap().as_deref(), Some("both\n"));
    }
    #[test]
    fn local_branches_check_outdated_state_dirty_worktree_and_index() {
        let (d, root) = repository();
        let r = Repo {
            dir: d.path(),
            root: &root,
        };
        write(&r, "entry", "base");
        let head = r
            .commit(&["entry".into()], "base", false, "", false)
            .unwrap();
        let current = r.status().unwrap().branch;
        for name in ["-", "--force", "@{-1}", "bad..name", "HEAD"] {
            assert!(r
                .branch(BranchAction::Create, name, &current, &head)
                .is_err());
        }
        r.branch(BranchAction::Create, "work/feature", &current, &head)
            .unwrap();
        assert!(r
            .branch(BranchAction::Merge, "work/feature", &current, &head)
            .is_err());
        write(&r, "entry", "unsaved changes");
        assert!(r
            .branch(BranchAction::Switch, &current, "work/feature", &head)
            .is_err());
        assert!(r
            .branch(BranchAction::Merge, &current, "work/feature", &head)
            .is_err());
        r.stage(&["entry".into()]).unwrap();
        assert!(run(
            &root,
            Request::Commit {
                paths: vec![],
                message: "stale".into(),
                amend: false,
                head: head.clone(),
                staged: true
            }
        )
        .is_err());
        assert_eq!(r.head(), head);
        assert_eq!(r.disk("entry").unwrap().unwrap(), "unsaved changes");
    }
    #[test]
    fn invalid_paths_and_revisions_do_not_reach_git() {
        let (d, root) = repository();
        let r = Repo {
            dir: d.path(),
            root: &root,
        };
        for path in ["../file", "/tmp", "", ".git/HEAD", "src/../x"] {
            assert!(r.stage(&[path.into()]).is_err())
        }
        assert!(r.revision("--all").is_err());
    }
}
