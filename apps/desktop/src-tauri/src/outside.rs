// What the app hands to other programs of the computer: a link to the browser, a film to its player, a
// question to a command. An AppImage runs with its own library, plugin and theme folders in the
// environment, and a program it starts would inherit them: the player would then look for its decoders
// among this app's few. On Linux each is started with the environment the computer gave.

/// Without holding the window up: on Linux an opener is watched for a moment.
pub fn open(app: &tauri::AppHandle, target: String) {
  #[cfg(target_os = "linux")]
  std::thread::spawn({
    let app = app.clone();
    move || open_now(&app, &target)
  });
  #[cfg(not(target_os = "linux"))]
  let _ = open_now(app, &target);
}

#[cfg(not(target_os = "linux"))]
pub fn open_now(app: &tauri::AppHandle, target: &str) -> Result<(), String> {
  use tauri_plugin_opener::OpenerExt;
  app.opener().open_url(target, None::<&str>).map_err(|e| e.to_string())
}

/// Each opener the desktop may have, until one takes it: it ends well, or is still at work after a moment.
#[cfg(target_os = "linux")]
pub fn open_now(_app: &tauri::AppHandle, target: &str) -> Result<(), String> {
  use std::{os::unix::process::CommandExt, process::Stdio, time::Duration};
  for mut command in open::commands(target) {
    computers_own(&mut command);
    let Ok(mut child) = command.stdin(Stdio::null()).stdout(Stdio::null()).stderr(Stdio::null()).process_group(0).spawn() else { continue };
    let mut ended = None;
    for _ in 0..25 {
      ended = child.try_wait().ok().flatten();
      if ended.is_some() {
        break;
      }
      std::thread::sleep(Duration::from_millis(10));
    }
    match ended {
      Some(status) if !status.success() => continue,
      Some(_) => {}
      None => drop(std::thread::spawn(move || child.wait())),
    }
    return Ok(());
  }
  Err("No program on this computer opens it".into())
}

/// The program's name in an AppImage's <root>/usr/bin.
#[cfg(any(target_os = "linux", test))]
const APP: &str = env!("CARGO_PKG_NAME");

/// Where the AppImage this app runs from is unpacked: <root>/usr/bin/<app>, with its starter in <root>.
#[cfg(target_os = "linux")]
fn unpacked() -> Option<std::path::PathBuf> {
  std::env::current_exe().ok().and_then(|exe| exe.ancestors().nth(3).filter(|r| r.join("AppRun").exists()).map(|r| r.to_path_buf()))
}

/// The AppImage's own file. The variable alone does not say so: an app started from another one's terminal inherits that.
#[cfg(target_os = "linux")]
pub fn appimage() -> Option<std::path::PathBuf> {
  unpacked().and(std::env::var_os("APPIMAGE")).map(std::path::PathBuf::from).filter(|file| file.is_file())
}

/// A variable as the computer has it.
#[cfg(target_os = "linux")]
pub fn computers_var(name: &str) -> Option<String> {
  let value = std::env::var(name).ok()?;
  unpacked().map_or(Some(value.clone()), |root| own(&root.to_string_lossy(), name, &value)).filter(|value| !value.is_empty())
}

/// Takes out of a command's environment what the AppImage put there.
#[cfg(target_os = "linux")]
pub fn computers_own(command: &mut std::process::Command) {
  let Some(root) = unpacked() else { return };
  // One that is not text is left as it is; `vars` would end the call there.
  for (name, value) in std::env::vars_os().filter_map(|(n, v)| Some((n.into_string().ok()?, v.into_string().ok()?))) {
    match own(&root.to_string_lossy(), &name, &value) {
      Some(kept) if kept == value => {}
      Some(kept) => drop(command.env(name, kept)),
      None => drop(command.env_remove(name)),
    }
  }
}

/// Below a folder an AppImage of this app is unpacked in.
#[cfg(any(target_os = "linux", test))]
fn in_ours(path: &str) -> bool {
  std::path::Path::new(path).ancestors().any(|root| root.join("AppRun").exists() && root.join("usr/bin").join(APP).is_file())
}

/// A variable as the computer had it: without the parts below `root`, or gone when nothing else was in it. An update
/// starts the new AppImage out of the old one, whose folders then stand behind its own: those go as well.
/// The few the AppImage sets to something other than its own folders go by name.
#[cfg(any(target_os = "linux", test))]
fn own(root: &str, name: &str, value: &str) -> Option<String> {
  if matches!(name, "APPDIR" | "APPIMAGE" | "ARGV0" | "OWD" | "GTK_THEME") || name.starts_with("GST_") {
    return None;
  }
  let below = |part: &str| part.strip_prefix(root).is_some_and(|rest| rest.is_empty() || rest.starts_with('/')) || part.starts_with('/') && in_ours(part);
  if !value.split(':').any(below) {
    return Some(value.into());
  }
  let kept: Vec<_> = value.split(':').filter(|part| !part.is_empty() && !below(part)).collect();
  (!kept.is_empty()).then(|| kept.join(":"))
}

#[cfg(test)]
mod tests {
  use super::own;

  #[test]
  fn another_program_gets_the_computers_own_environment() {
    let root = "/tmp/.mount_VocoAB";
    for (name, value, kept) in [
      ("LD_LIBRARY_PATH", "/tmp/.mount_VocoAB/usr/lib/:/tmp/.mount_VocoAB/lib/:", None),
      ("PATH", "/tmp/.mount_VocoAB/usr/bin/:/usr/local/bin:/usr/bin", Some("/usr/local/bin:/usr/bin")),
      ("XDG_DATA_DIRS", "/tmp/.mount_VocoAB/usr/share:/usr/share:", Some("/usr/share")),
      ("GTK_DATA_PREFIX", "/tmp/.mount_VocoAB", None),
      ("GTK_PATH", "/tmp/.mount_VocoAB//usr/lib/gtk-3.0", None),
      ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", "no", None),
      ("GTK_THEME", "Adwaita:light", None),
      ("APPIMAGE", "/opt/Vocorum.AppImage", None),
      ("LANG", "en_GB.UTF-8", Some("en_GB.UTF-8")),
      ("LS_COLORS", "a=1::b=2:", Some("a=1::b=2:")),
      ("OTHER", "/tmp/.mount_VocoABC/x", Some("/tmp/.mount_VocoABC/x")),
    ] {
      assert_eq!(own(root, name, value).as_deref(), kept, "{name}");
    }
  }

  #[test]
  fn what_the_appimage_before_an_update_put_there_goes_too() {
    let folder = crate::kept::tests::Folder::new("outside-updated");
    let folder = folder.0.to_str().unwrap();
    let unpacked = |name: &str, app: &str| {
      let root = format!("{folder}/{name}");
      std::fs::create_dir_all(format!("{root}/usr/bin")).unwrap();
      std::fs::write(format!("{root}/AppRun"), "").unwrap();
      std::fs::write(format!("{root}/usr/bin/{app}"), "").unwrap();
      root
    };
    let (now, before, another) = (unpacked("now", super::APP), unpacked("before", super::APP), unpacked("another", "editor"));
    let kept = |value: String| own(&now, "XDG_DATA_DIRS", &value);
    assert_eq!(kept(format!("{now}/usr/share/:/usr/share:{before}/usr/share/:{before}/usr/share:/opt/share:")).as_deref(), Some("/usr/share:/opt/share"));
    assert_eq!(kept(format!("{before}/usr/share")), None);
    // Another program's stays.
    assert_eq!(kept(format!("{another}/usr/share:/usr/share")), Some(format!("{another}/usr/share:/usr/share")));
  }
}
