//! Register the bundled macOS launcher only after a user requests it in the
//! Feather menu. Never put a cargo build or an App Translocation path on PATH.
use crate::i18n::tr;
use std::{
    env, fs,
    io::{self, Read, Write},
    os::unix::fs::{symlink, OpenOptionsExt, PermissionsExt},
    path::{Path, PathBuf},
};
use tauri::{AppHandle, Manager};
use tauri_plugin_dialog::{DialogExt, MessageDialogButtons};

const LAUNCHER: &str = "Contents/Resources/feather-cli/feather";
const PATH_LINE: &str = r#"# Feather CLI (dev.feather.ide)
case ":$PATH:" in
  *":$HOME/.local/bin:"*) ;;
  *) export PATH="${PATH:+$PATH:}$HOME/.local/bin" ;;
esac
"#;
const FISH_PATH: &str = r#"# Feather CLI (dev.feather.ide)
if not contains -- "$HOME/.local/bin" $PATH
    set -gx PATH $PATH "$HOME/.local/bin"
end
"#;

struct Shell {
    home: PathBuf,
    paths: Vec<PathBuf>,
    shell: PathBuf,
    zdotdir: Option<PathBuf>,
    config: Option<PathBuf>,
}

impl Shell {
    fn current(app: &AppHandle) -> Result<Self, String> {
        let home = app.path().home_dir().map_err(|e| e.to_string())?;
        Ok(Self {
            home,
            // Finder's PATH is often shorter than a terminal's.
            paths: env::split_paths(&env::var_os("PATH").unwrap_or_default())
                .filter(|p| p.is_absolute())
                .chain(["/usr/local/bin", "/opt/homebrew/bin"].map(PathBuf::from))
                .collect(),
            shell: env::var_os("SHELL")
                .map(PathBuf::from)
                .unwrap_or_else(|| "/bin/zsh".into()),
            zdotdir: env::var_os("ZDOTDIR")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute()),
            config: env::var_os("XDG_CONFIG_HOME")
                .map(PathBuf::from)
                .filter(|p| p.is_absolute()),
        })
    }

    fn profile(&self) -> Option<(PathBuf, &'static str)> {
        match self.shell.file_name()?.to_str()? {
            "zsh" => Some((
                self.zdotdir.as_ref().unwrap_or(&self.home).join(".zshrc"),
                PATH_LINE,
            )),
            "bash" => {
                // A new .bash_profile would shadow an existing login profile.
                let profile = [".bash_profile", ".bash_login", ".profile"]
                    .iter()
                    .map(|p| self.home.join(p))
                    .find(|p| p.symlink_metadata().is_ok())
                    .unwrap_or_else(|| self.home.join(".bash_profile"));
                Some((profile, PATH_LINE))
            }
            "sh" => Some((self.home.join(".profile"), PATH_LINE)),
            "fish" => Some((
                self.config
                    .clone()
                    .unwrap_or_else(|| self.home.join(".config"))
                    .join("fish/conf.d/feather.fish"),
                FISH_PATH,
            )),
            _ => None,
        }
    }

    fn request_registration(
        &self,
        exe: &Path,
        confirm: impl FnOnce() -> bool,
    ) -> Result<Option<PathBuf>, String> {
        let dir = bundle(exe).ok_or(tr("cli.bundle"))?;
        if dir
            .components()
            .any(|c| c.as_os_str() == "AppTranslocation")
        {
            return Err(tr("cli.move").to_owned());
        }
        if !confirm() {
            return Ok(None);
        }
        self.register(&dir.join(LAUNCHER)).map(Some)
    }

    fn register(&self, launcher: &Path) -> Result<PathBuf, String> {
        let bin = self.home.join(".local/bin");
        let link = bin.join("feather");
        for dir in &self.paths {
            let other = dir.join("feather");
            if other != link
                && executable(&other)
                && other.canonicalize().ok() != launcher.canonicalize().ok()
            {
                return Err(message("cli.conflict", &other));
            }
        }
        link_launcher(&link, launcher)?;
        if !self.paths.contains(&bin) {
            let Some((profile, snippet)) = self.profile() else {
                return Err(message("cli.path", &bin));
            };
            append_path(&profile, snippet).map_err(|_| message("cli.profile", &profile))?;
        }
        Ok(link)
    }
}

fn executable(path: &Path) -> bool {
    path.metadata()
        .is_ok_and(|m| m.is_file() && m.permissions().mode() & 0o111 != 0)
}

fn message(key: &'static str, path: &Path) -> String {
    tr(key).replace("{path}", &path.to_string_lossy())
}

fn link_launcher(link: &Path, launcher: &Path) -> Result<(), String> {
    if !executable(launcher) {
        return Err(message("cli.unavailable", launcher));
    }
    let bin = link.parent().ok_or(tr("file.invalidPath"))?;
    fs::create_dir_all(bin).map_err(|_| message("cli.write", link))?;
    match symlink(launcher, link) {
        Ok(()) => return Ok(()),
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => (),
        Err(_) => return Err(message("cli.write", link)),
    }
    let previous = fs::read_link(link).map_err(|_| message("cli.conflict", link))?;
    if previous == launcher {
        return Ok(());
    }
    // Update the old link if the bundle was renamed or moved. Leave unrelated
    // links (even broken ones) and regular files alone.
    if !previous.ends_with(LAUNCHER)
        || !previous
            .ancestors()
            .nth(4)
            .is_some_and(|p| p.extension().is_some_and(|ext| ext == "app"))
    {
        return Err(message("cli.conflict", link));
    }
    let temp = tempfile::tempdir_in(bin).map_err(|_| message("cli.write", link))?;
    let new = temp.path().join("feather");
    symlink(launcher, &new).map_err(|_| message("cli.write", link))?;
    if fs::read_link(link).ok().as_ref() != Some(&previous) {
        return Err(message("cli.conflict", link));
    }
    fs::rename(new, link).map_err(|_| message("cli.write", link))
}

fn append_path(profile: &Path, snippet: &str) -> io::Result<()> {
    if let Some(dir) = profile.parent() {
        fs::create_dir_all(dir)?
    }
    // Append in place to preserve existing bytes, permissions and ownership.
    // O_NOFOLLOW prevents changing an unrelated file through a dotfile link.
    let mut file = fs::OpenOptions::new()
        .read(true)
        .append(true)
        .create(true)
        .mode(0o600)
        .custom_flags(libc::O_NOFOLLOW | libc::O_NONBLOCK)
        .open(profile)?;
    // Concurrent registrations may briefly hold the same profile lock. Keep
    // installation bounded if an unrelated editor keeps the file locked.
    let mut retries = 10;
    loop {
        match file.try_lock() {
            Ok(()) => break,
            Err(fs::TryLockError::WouldBlock) if retries > 0 => {
                retries -= 1;
                std::thread::sleep(std::time::Duration::from_millis(10));
            }
            Err(error) => return Err(error.into()),
        }
    }
    let meta = file.metadata()?;
    if !meta.is_file() || meta.len() > 2_000_000 {
        return Err(io::ErrorKind::InvalidData.into());
    }
    let mut content = String::new();
    file.read_to_string(&mut content)?;
    if content.contains(snippet) {
        return Ok(());
    }
    if content.contains("# Feather CLI (dev.feather.ide)")
        || (snippet == FISH_PATH && !content.is_empty())
    {
        return Err(io::ErrorKind::AlreadyExists.into());
    }
    let prefix = if content.is_empty() || content.ends_with('\n') {
        ""
    } else {
        "\n"
    };
    file.write_all(format!("{prefix}{snippet}").as_bytes())
}

fn bundle(exe: &Path) -> Option<&Path> {
    let app = exe.parent()?.parent()?.parent()?;
    (app.extension()? == "app" && exe.ends_with("Contents/MacOS/feather")).then_some(app)
}

pub fn register_from_menu(app: &AppHandle) {
    let handle = app.clone();
    tauri::async_runtime::spawn_blocking(move || {
        let Some(window) = handle.get_webview_window("main") else {
            return;
        };
        let exe = env::current_exe().unwrap_or_default();
        let result = Shell::current(&handle).and_then(|shell| {
            shell.request_registration(&exe, || {
                handle
                    .dialog()
                    .message(tr("cli.confirm"))
                    .title(tr("menu.cli"))
                    .parent(&window)
                    .buttons(MessageDialogButtons::OkCancelCustom(
                        tr("cli.register").to_owned(),
                        tr("action.cancel").to_owned(),
                    ))
                    .blocking_show()
            })
        });
        let text = match result {
            Ok(Some(path)) => message("cli.ready", &path),
            Ok(None) => return,
            Err(error) => error,
        };
        handle
            .dialog()
            .message(text)
            .title(tr("menu.cli"))
            .parent(&window)
            .show(|_| {});
    });
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::process::Command;

    fn shell(home: &Path) -> Shell {
        Shell {
            home: home.to_owned(),
            paths: vec![PathBuf::from("/usr/bin"), PathBuf::from("/bin")],
            shell: "/bin/zsh".into(),
            zdotdir: None,
            config: None,
        }
    }

    fn script(path: &Path, contents: &str) {
        fs::create_dir_all(path.parent().unwrap()).unwrap();
        fs::write(path, contents).unwrap();
        fs::set_permissions(path, fs::Permissions::from_mode(0o755)).unwrap();
    }

    fn fixture(home: &Path) -> PathBuf {
        let app = home.join("My Apps/Feather 测试.app");
        let launcher = app.join(LAUNCHER);
        // Keep the actual packaged script and replace only the OS dispatcher.
        script(
            &launcher,
            &include_str!("../cli/feather")
                .replace("/usr/bin/open", r#""$app/Contents/MacOS/feather""#),
        );
        script(
            &app.join("Contents/MacOS/feather"),
            "#!/bin/sh\nprintf '%s\\n' \"$@\"\n",
        );
        launcher
    }

    #[test]
    fn cancelling_registration_leaves_the_command_and_profile_untouched() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        fixture(home);
        let exe = home.join("My Apps/Feather 测试.app/Contents/MacOS/feather");
        let shell = shell(home);
        let profile = home.join(".zshrc");
        assert_eq!(shell.request_registration(&exe, || false).unwrap(), None);
        assert!(!home.join(".local").exists());
        assert!(!profile.exists());

        let link = home.join(".local/bin/feather");
        let old = home.join("Old.app").join(LAUNCHER);
        fs::create_dir_all(link.parent().unwrap()).unwrap();
        symlink(&old, &link).unwrap();
        fs::write(&profile, "# keep").unwrap();
        assert_eq!(shell.request_registration(&exe, || false).unwrap(), None);
        assert_eq!(fs::read_link(link).unwrap(), old);
        assert_eq!(fs::read_to_string(profile).unwrap(), "# keep");
    }

    #[test]
    fn confirmed_registration_is_idempotent_and_an_interactive_shell_finds_the_command() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().join("User Name");
        let launcher = fixture(&home);
        let shell = shell(&home);
        let profile = home.join(".zshrc");
        fs::write(&profile, "# keep this comment").unwrap();
        let exe = home.join("My Apps/Feather 测试.app/Contents/MacOS/feather");
        let link = shell.request_registration(&exe, || true).unwrap().unwrap();
        assert_eq!(
            shell.request_registration(&exe, || true).unwrap(),
            Some(link.clone())
        );
        assert_eq!(fs::read_link(&link).unwrap(), launcher);
        assert_eq!(
            fs::read_to_string(profile).unwrap(),
            format!("# keep this comment\n{PATH_LINE}")
        );
        let result = Command::new("/bin/zsh")
            .env_clear()
            .env("HOME", &home)
            .env("ZDOTDIR", &home)
            .env("PATH", "/usr/bin:/bin")
            .args(["-ic", "command -v feather && feather --help"])
            .output()
            .unwrap();
        assert!(result.status.success(), "{:?}", result);
        let stdout = String::from_utf8(result.stdout).unwrap();
        assert!(stdout.contains(link.to_str().unwrap()));
        assert!(stdout.contains("Usage: feather"));
    }

    #[test]
    fn launcher_preserves_paths_and_opens_a_new_instance() {
        let tmp = tempfile::tempdir().unwrap();
        let cwd = tmp.path().canonicalize().unwrap();
        let mut shell = shell(&cwd);
        shell.paths.push(cwd.join(".local/bin"));
        let launcher = fixture(&cwd);
        let link = shell.register(&launcher).unwrap();
        assert!(!cwd.join(".zshrc").exists());
        let file = "文 件 '$(touch bad)' #.py";
        fs::write(cwd.join(file), "").unwrap();
        fs::create_dir(cwd.join("-folder")).unwrap();
        let app = cwd.join("My Apps/Feather 测试.app");
        let paths = "--env\nPATH=/usr/bin:/bin\n--env\nSHELL=/bin/zsh\n";
        let invoke = |args: &[&str]| {
            Command::new(&link)
                .env_clear()
                .env("SHELL", "/bin/zsh")
                .env("PATH", "/usr/bin:/bin")
                .current_dir(&cwd)
                .args(args)
                .output()
                .unwrap()
        };
        for (args, path) in [
            (vec!["."], cwd.join(".")),
            (vec![file], cwd.join(file)),
            (vec!["--", "-folder"], cwd.join("-folder")),
            (vec![cwd.to_str().unwrap()], cwd.clone()),
        ] {
            let result = invoke(&args);
            assert!(result.status.success(), "{result:?}");
            assert_eq!(
                String::from_utf8(result.stdout).unwrap(),
                format!("{paths}-n\n{}\n--args\n{}\n", app.display(), path.display())
            );
        }
        assert!(!cwd.join("bad").exists());
        assert_eq!(
            String::from_utf8(invoke(&[]).stdout).unwrap(),
            format!("{paths}{}\n", app.display())
        );
        for args in [
            vec!["missing"],
            vec![""],
            vec!["--"],
            vec![".", file],
            vec!["--invalid"],
        ] {
            let result = invoke(&args);
            assert!(!result.status.success());
            assert!(result.stdout.is_empty());
        }
    }

    #[test]
    fn launcher_forwards_unicode_shell_directories_as_literal_open_environment_values() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path().canonicalize().unwrap().join("用户 测试");
        let launcher = fixture(&home);
        let link = shell(&home).register(&launcher).unwrap();
        let profile = home.join("配置 '$HOME' #");
        let target = home.join("中文项目");
        fs::create_dir(&target).unwrap();
        for args in [vec![], vec!["中文项目"]] {
            let output = Command::new(&link)
                .env_clear()
                .env("HOME", &home)
                .env("ZDOTDIR", &profile)
                .env("XDG_CONFIG_HOME", &profile)
                .env("CFFIXED_USER_HOME", &home)
                .env("PATH", "/usr/bin:/bin")
                .current_dir(&home)
                .args(&args)
                .output()
                .unwrap();
            assert!(output.status.success(), "{output:?}");
            let stdout = String::from_utf8(output.stdout).unwrap();
            let argv: Vec<_> = stdout.lines().collect();
            for (key, value) in [
                ("HOME", &home),
                ("ZDOTDIR", &profile),
                ("XDG_CONFIG_HOME", &profile),
                ("CFFIXED_USER_HOME", &home),
            ] {
                let assignment = format!("{key}={}", value.display());
                assert!(
                    argv.windows(2).any(|a| a == ["--env", assignment.as_str()]),
                    "{key} missing from {argv:?}"
                );
            }
            if !args.is_empty() {
                assert!(argv.ends_with(&["--args", target.to_str().unwrap()]));
            }
        }
    }

    #[test]
    fn launcher_rejects_unreadable_targets_before_launch_services() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let launcher = fixture(home);
        let dir = home.join("locked");
        fs::create_dir(&dir).unwrap();
        let file = home.join("private");
        fs::write(&file, "private").unwrap();
        for (path, mode) in [(&file, 0), (&dir, 0o400), (&dir, 0o100)] {
            fs::set_permissions(path, fs::Permissions::from_mode(mode)).unwrap();
            let output = Command::new(&launcher).arg(path).output().unwrap();
            fs::set_permissions(path, fs::Permissions::from_mode(0o700)).unwrap();
            assert_eq!(output.status.code(), Some(1), "{output:?}");
            assert!(output.stdout.is_empty());
            assert!(String::from_utf8(output.stderr)
                .unwrap()
                .contains("Permission denied"));
        }
    }

    #[test]
    fn concurrent_registrations_share_a_single_profile_entry() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let launcher = fixture(home);
        let profile = home.join(".zshrc");
        fs::write(&profile, "# keep").unwrap();
        let locked = fs::File::open(&profile).unwrap();
        locked.lock().unwrap();
        std::thread::scope(|scope| {
            scope.spawn(move || {
                std::thread::sleep(std::time::Duration::from_millis(20));
                locked.unlock().unwrap();
            });
            shell(home).register(&launcher).unwrap();
        });
        shell(home).register(&launcher).unwrap();
        assert_eq!(
            fs::read_to_string(profile).unwrap(),
            format!("# keep\n{PATH_LINE}")
        );
    }

    #[test]
    fn moved_bundle_repairs_its_link_but_never_clobbers_other_commands() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let launcher = fixture(home);
        let mut shell = shell(home);
        let link = shell.register(&launcher).unwrap();
        let new = home.join("Moved.app");
        fs::rename(home.join("My Apps/Feather 测试.app"), &new).unwrap();
        let launcher = new.join(LAUNCHER);
        shell.register(&launcher).unwrap();
        assert_eq!(fs::read_link(&link).unwrap(), launcher);
        fs::remove_file(&link).unwrap();
        symlink("missing", &link).unwrap();
        assert!(shell.register(&launcher).is_err());
        assert_eq!(fs::read_link(&link).unwrap(), Path::new("missing"));
        fs::remove_file(&link).unwrap();
        fs::write(&link, b"original").unwrap();
        assert!(shell.register(&launcher).is_err());
        assert_eq!(fs::read(&link).unwrap(), b"original");
        fs::remove_file(&link).unwrap();
        shell.paths.push(home.join("other"));
        script(&home.join("other/feather"), "#!/bin/sh");
        assert!(shell.register(&launcher).is_err());
        assert!(!link.exists());
    }

    #[test]
    fn profiles_respect_dotfile_locations_and_never_follow_links() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let launcher = fixture(home);
        let mut shell = shell(home);
        let profile = home.join(".profile");
        fs::write(&profile, "# keep\n").unwrap();
        shell.shell = "/bin/bash".into();
        shell.register(&launcher).unwrap();
        assert!(!home.join(".bash_profile").exists());
        let result = Command::new("/bin/bash")
            .env_clear()
            .env("HOME", home)
            .env("PATH", "/usr/bin:/bin")
            .args([
                "--noprofile",
                "--norc",
                "-c",
                r#". "$HOME/.profile" && feather --help"#,
            ])
            .output()
            .unwrap();
        assert!(result.status.success(), "{result:?}");
        shell.shell = "/bin/zsh".into();
        shell.zdotdir = Some(home.join("zsh"));
        fs::create_dir(home.join("zsh")).unwrap();
        let unrelated = home.join("unrelated");
        fs::write(&unrelated, "test").unwrap();
        symlink(&unrelated, home.join("zsh/.zshrc")).unwrap();
        assert!(shell.register(&launcher).is_err());
        assert_eq!(fs::read_to_string(unrelated).unwrap(), "test");
        shell.shell = "/bin/fish".into();
        shell.register(&launcher).unwrap();
        assert_eq!(
            fs::read_to_string(home.join(".config/fish/conf.d/feather.fish")).unwrap(),
            FISH_PATH
        );
        shell.shell = "/bin/unknown".into();
        assert!(shell.register(&launcher).is_err());
    }

    #[test]
    fn registration_keeps_the_link_when_path_needs_manual_setup() {
        let tmp = tempfile::tempdir().unwrap();
        let home = tmp.path();
        let launcher = fixture(home);
        let mut shell = shell(home);
        let bin = home.join(".local/bin");
        let link = bin.join("feather");
        let profile = home.join(".config/fish/conf.d/feather.fish");
        shell.shell = "/bin/fish".into();
        fs::create_dir_all(profile.parent().unwrap()).unwrap();
        fs::write(&profile, "# custom script").unwrap();
        assert!(shell.register(&launcher).unwrap_err().contains("PATH"));
        assert_eq!(fs::read_link(&link).unwrap(), launcher);
        assert_eq!(fs::read_to_string(&profile).unwrap(), "# custom script");

        shell.paths.push(bin);
        assert_eq!(shell.register(&launcher).unwrap(), link);
        assert_eq!(fs::read_to_string(profile).unwrap(), "# custom script");
    }

    #[test]
    fn only_packaged_executables_can_register() {
        assert_eq!(
            bundle(Path::new(
                "/Applications/Feather.app/Contents/MacOS/feather"
            )),
            Some(Path::new("/Applications/Feather.app"))
        );
        let tmp = tempfile::tempdir().unwrap();
        let shell = shell(tmp.path());
        for path in [
            "/src/target/release/feather",
            "/tmp/Fake/Contents/MacOS/feather",
            "/tmp/AppTranslocation/id/d/Feather.app/Contents/MacOS/feather",
        ] {
            assert!(shell
                .request_registration(Path::new(path), || panic!("unexpected prompt for {path}"))
                .is_err());
        }
        assert!(!tmp.path().join(".local").exists());
    }
}
