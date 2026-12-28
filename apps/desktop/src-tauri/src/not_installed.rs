// Why an update was not installed, in words for the person. The updater's own kinds of errors say most of it. Of a .deb it
// says only that it was not installed, whether the person cancelled, nobody could ask for the password or dpkg failed:
// there the system is asked here first, and answers which.

use tauri_plugin_updater::{Error, Update};

/// The page knows it by these words (web/src/failure.ts) and shows nothing; one from before it shows them.
pub const CANCELLED: &str = "The update was cancelled and stays ready.";
const NO_PASSWORD: &str = "The update needs your password, and Vocorum didn't get it.";
const NO_ROOM: &str = "The update didn't install, because this computer's disk is full.";
const NOT_ARRIVED: &str = "The update didn't arrive from your hub. Check the connection and try again.";
const NOT_SIGNED: &str = "The update was refused, because its file is not the one the publisher signed.";
const NOT_ALLOWED: &str = if cfg!(windows) { "Windows didn't allow the update to be installed." } else { "Your Mac didn't allow the update to be installed." };
const FAILED: &str = "The update didn't install. Try again.";

// Only a .deb is asked about here.
#[cfg_attr(not(target_os = "linux"), allow(dead_code))]
#[derive(Debug)]
pub enum Why {
  Cancelled,
  NoPassword,
  Failed(Error),
}

impl From<Error> for Why {
  fn from(error: Error) -> Self {
    Why::Failed(error)
  }
}

/// For the app's log.
impl std::fmt::Display for Why {
  fn fmt(&self, f: &mut std::fmt::Formatter) -> std::fmt::Result {
    match self {
      Why::Cancelled => f.write_str("the request for the password was dismissed"),
      Why::NoPassword => f.write_str("no password for it"),
      Why::Failed(error) => write!(f, "{error}"),
    }
  }
}

impl Why {
  pub fn said(&self) -> &'static str {
    let error = match self {
      Why::Cancelled => return CANCELLED,
      Why::NoPassword => return NO_PASSWORD,
      Why::Failed(error) => error,
    };
    use std::io::ErrorKind::{PermissionDenied, QuotaExceeded, StorageFull};
    match error {
      Error::AuthenticationFailed => NO_PASSWORD,
      Error::Reqwest(error) if !error.is_builder() => NOT_ARRIVED,
      Error::Minisign(_) | Error::Base64(_) | Error::SignatureUtf8(_) | Error::SignedVersionMismatch { .. } | Error::MissingSignedVersion => NOT_SIGNED,
      Error::Io(error) if matches!(error.kind(), StorageFull | QuotaExceeded) => NO_ROOM,
      // The answer to their own question, too: No on Windows, no password on a Mac.
      Error::Io(error) if error.kind() == PermissionDenied && cfg!(any(windows, target_os = "macos")) => NOT_ALLOWED,
      _ => FAILED,
    }
  }
}

impl Why {
  /// The person was asked for the password, or would have been: only a press of theirs may ask so soon again.
  pub fn asked(&self) -> bool {
    matches!(self, Why::Cancelled | Why::NoPassword | Why::Failed(Error::PackageInstallFailed))
  }
}

/// A .deb installs as root, so the system asks for a password.
#[cfg(target_os = "linux")]
pub fn is_deb() -> bool {
  matches!(tauri::utils::platform::bundle_type(), Some(tauri::utils::config::BundleType::Deb))
}

/// Installs the file the updater fetched, whose signature it has checked.
pub fn install(app: &tauri::AppHandle, update: &Update, file: &[u8]) -> Result<(), Why> {
  #[cfg(target_os = "linux")]
  if is_deb() {
    return deb::install(app, update, file);
  }
  #[cfg(not(target_os = "linux"))]
  let _ = app;
  Ok(update.install(file)?)
}

#[cfg(target_os = "linux")]
mod deb {
  use super::{Error, Update, Why};
  use tauri::Manager;
  use std::fs::{OpenOptions, Permissions};
  use std::io::Write;
  use std::os::unix::fs::{OpenOptionsExt, PermissionsExt};
  use std::path::{Path, PathBuf};
  use std::process::Command;

  #[derive(Debug, PartialEq)]
  pub enum Answer {
    Installed,
    Cancelled,
    /// The window asked, and got no password that is right.
    Refused,
    /// There is no pkexec, or no window of the desktop that asks for it.
    NotGiven,
    /// The password was given, and dpkg failed.
    Failed,
  }

  pub fn install(app: &tauri::AppHandle, update: &Update, file: &[u8]) -> Result<(), Why> {
    // The signature and the version it was made for, of these very bytes: whoever calls this.
    update.verify(file)?;
    // /tmp can be small.
    let places: Vec<PathBuf> = [Some(std::env::temp_dir()), app.path().cache_dir().ok()].into_iter().flatten().collect();
    by_password(Command::new("pkexec"), &places, file, || update.install(file), || ["zenity", "kdialog"].into_iter().any(there))
  }

  /// `others`: the updater's own ways to ask, a small window of zenity's or kdialog's and sudo in a terminal. Whoever gets
  /// no question from pkexec still has them. They begin with pkexec once more, so someone it has asked would see the same
  /// window again, and after a Cancel there still the next one. `window`: there is one of the two.
  pub fn by_password(pkexec: Command, places: &[PathBuf], file: &[u8], others: impl FnOnce() -> Result<(), Error>, window: impl FnOnce() -> bool) -> Result<(), Why> {
    match ask(pkexec, places, file).map_err(Error::Io)? {
      Answer::Installed => Ok(()),
      Answer::Cancelled => Err(Why::Cancelled),
      Answer::Refused => Err(Why::NoPassword),
      Answer::NotGiven => others().map_err(|error| if window() { error.into() } else { Why::NoPassword }),
      Answer::Failed => Err(Error::PackageInstallFailed.into()),
    }
  }

  fn there(program: &str) -> bool {
    std::env::var_os("PATH").is_some_and(|path| std::env::split_paths(&path).any(|dir| dir.join(program).is_file()))
  }

  /// The file is installed as root, so nobody else may change it on the way: a new folder that is this person's alone from
  /// its first moment, whatever the umask, and that goes with the answer. Of several places that do not take the file, the
  /// first says why.
  fn kept(places: &[PathBuf], file: &[u8]) -> std::io::Result<(tempfile::TempDir, PathBuf)> {
    let keep = |place: &Path| {
      let dir = tempfile::Builder::new().prefix("vocorum-update").permissions(Permissions::from_mode(0o700)).tempdir_in(place)?;
      let package = dir.path().join("vocorum.deb");
      OpenOptions::new().write(true).create_new(true).mode(0o600).open(&package)?.write_all(file)?;
      Ok((dir, package))
    };
    let mut why = None;
    for place in places {
      match keep(place) {
        Ok(kept) => return Ok(kept),
        Err(error) => why = why.or(Some(error)),
      }
    }
    Err(why.unwrap_or_else(|| std::io::ErrorKind::NotFound.into()))
  }

  /// With the updater's own command.
  fn ask(mut pkexec: Command, places: &[PathBuf], file: &[u8]) -> std::io::Result<Answer> {
    let (_dir, package) = kept(places, file)?;
    let answer = match pkexec.args(["dpkg", "-i"]).arg(&package).output() {
      Ok(answer) => answer,
      Err(error) => {
        eprintln!("[vocorum] installing the package: no pkexec: {error}");
        return Ok(Answer::NotGiven);
      }
    };
    if !answer.status.success() {
      eprintln!("[vocorum] installing the package: {}: {}", answer.status, String::from_utf8_lossy(&answer.stderr).trim());
    }
    // pkexec(1): 126 is a request that was dismissed, 127 one that got no permission; every other number is dpkg's. Whether
    // anybody was asked it says in words alone, which it does not translate.
    Ok(match answer.status.code() {
      Some(0) => Answer::Installed,
      Some(126) => Answer::Cancelled,
      Some(127) if String::from_utf8_lossy(&answer.stderr).contains("Not authorized") => Answer::Refused,
      Some(127) | None => Answer::NotGiven,
      Some(_) => Answer::Failed,
    })
  }
}

#[cfg(test)]
mod tests {
  use super::*;
  use std::io::{Error as Io, ErrorKind};

  #[test]
  fn someone_who_cancelled_is_not_told_of_a_fault_and_the_offer_stays() {
    assert_eq!(Why::Cancelled.said(), "The update was cancelled and stays ready.");
  }

  #[test]
  fn a_password_that_was_not_given_is_the_reason() {
    assert_eq!(Why::NoPassword.said(), "The update needs your password, and Vocorum didn't get it.");
    assert_eq!(Why::from(Error::AuthenticationFailed).said(), Why::NoPassword.said());
  }

  // Automatic updates would put the window up again after five minutes.
  #[test]
  fn only_a_request_for_the_password_keeps_the_next_one_nobody_asked_for_waiting() {
    for why in [Why::Cancelled, Why::NoPassword, Error::PackageInstallFailed.into()] {
      assert!(why.asked(), "{why}");
    }
    assert!(!Why::from(Error::Network("503".into())).asked() && !Why::from(Error::Io(Io::from(ErrorKind::StorageFull))).asked());
  }

  #[test]
  fn a_full_disk_is_the_reason() {
    for full in [ErrorKind::StorageFull, ErrorKind::QuotaExceeded] {
      // Also as the unpacking of an archive hands it on.
      assert_eq!(Why::from(Error::Io(Io::new(full, "failed to unpack"))).said(), "The update didn't install, because this computer's disk is full.");
    }
    #[cfg(unix)]
    assert_eq!(Why::from(Error::Io(Io::from_raw_os_error(28))).said(), NO_ROOM);
    #[cfg(windows)]
    assert_eq!(Why::from(Error::Io(Io::from_raw_os_error(112))).said(), NO_ROOM);
  }

  #[tokio::test]
  async fn a_line_that_broke_while_the_file_came_is_the_reason() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let hub = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let at = format!("http://{}/", hub.local_addr().unwrap());
    tokio::spawn(async move {
      let (mut line, _) = hub.accept().await.unwrap();
      let _ = line.read(&mut [0; 1024]).await;
      let _ = line.write_all(b"HTTP/1.1 200 OK\r\ncontent-length: 1000\r\n\r\nhalf").await;
    });
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = reqwest::Client::builder().no_proxy().build().unwrap();
    let broke = client.get(at).send().await.unwrap().bytes().await.unwrap_err();
    assert_eq!(Why::from(Error::Reqwest(broke)).said(), "The update didn't arrive from your hub. Check the connection and try again.");
  }

  #[test]
  fn a_file_that_is_not_the_publishers_is_the_reason() {
    for error in [Error::SignedVersionMismatch { signed: "0.3.0".into(), announced: "0.3.1".into() }, Error::MissingSignedVersion, Error::SignatureUtf8("?".into())] {
      assert_eq!(Why::from(error).said(), "The update was refused, because its file is not the one the publisher signed.");
    }
  }

  // Windows says so when its question is answered with No, a Mac when its password is not given.
  #[test]
  fn a_system_that_did_not_allow_it_is_the_reason() {
    let denied = Why::from(Error::Io(Io::from(ErrorKind::PermissionDenied))).said();
    assert_eq!(denied, if cfg!(windows) { "Windows didn't allow the update to be installed." } else if cfg!(target_os = "macos") { "Your Mac didn't allow the update to be installed." } else { FAILED });
  }

  #[test]
  fn what_is_not_known_is_not_guessed_at() {
    for error in [Error::PackageInstallFailed, Error::TempDirNotFound, Error::InvalidUpdaterFormat, Error::Network("503".into()), Error::Io(Io::from(ErrorKind::NotFound))] {
      assert_eq!(Why::from(error).said(), "The update didn't install. Try again.");
    }
  }

  #[cfg(target_os = "linux")]
  mod deb {
    use super::*;
    use std::process::Command;

    /// A pkexec that does this with "dpkg", "-i" and the package as $1, $2 and $3.
    fn pkexec(does: &str) -> Command {
      let mut command = Command::new("sh");
      command.args(["-c", does, "pkexec"]);
      command
    }

    /// What came of it, and whether the updater's own ways were asked, which end with `others`.
    fn install(pkexec: Command, others: Result<(), Error>, window: bool) -> (Result<(), &'static str>, bool) {
      let (dir, mut asked) = (tempfile::tempdir().unwrap(), false);
      let done = super::super::deb::by_password(pkexec, &[dir.path().to_path_buf()], b"the file", || { asked = true; others }, || window);
      assert_eq!(std::fs::read_dir(dir.path()).unwrap().count(), 0, "the package stayed behind");
      (done.map_err(|why| why.said()), asked)
    }
    const NOT_AUTHORIZED: &str = "echo 'Error executing command as another user: Not authorized' >&2; exit 127";
    const NO_AGENT: &str = "echo 'Error executing command as another user: No authentication agent found.' >&2; exit 127";
    const NO_TERMINAL: &str = "echo 'Error creating textual authentication agent: Error opening current controlling terminal' >&2; exit 127";

    #[test]
    fn a_password_that_was_given_installs_it() {
      assert_eq!(install(pkexec("exit 0"), Err(Error::PackageInstallFailed), true), (Ok(()), false));
    }

    #[test]
    fn someone_who_cancelled_is_not_asked_again_in_another_window() {
      assert_eq!(install(pkexec("echo 'Error executing command as another user: Request dismissed' >&2; exit 126"), Ok(()), true), (Err(CANCELLED), false));
    }

    #[test]
    fn someone_whose_password_was_wrong_is_not_asked_again_in_another_window() {
      assert_eq!(install(pkexec(NOT_AUTHORIZED), Ok(()), true), (Err(NO_PASSWORD), false));
    }

    #[test]
    fn who_was_not_asked_by_pkexec_still_has_the_other_ways() {
      let ways = || [pkexec(NO_AGENT), pkexec(NO_TERMINAL), pkexec("kill -9 $$"), Command::new("/nowhere/pkexec"), Command::new("/dev/null")];
      for pkexec in ways() {
        assert_eq!(install(pkexec, Ok(()), true), (Ok(()), true));
      }
      // They did not do it either. With nothing there that could have asked, it is the password.
      for pkexec in ways() {
        assert_eq!(install(pkexec, Err(Error::PackageInstallFailed), true), (Err(FAILED), true));
      }
      for pkexec in ways() {
        assert_eq!(install(pkexec, Err(Error::Io(Io::from(ErrorKind::NotFound))), false), (Err(NO_PASSWORD), true));
      }
    }

    #[test]
    fn a_package_that_dpkg_does_not_take_is_not_the_password() {
      assert_eq!(install(pkexec("echo 'dpkg: error: dpkg frontend lock was locked by another process' >&2; exit 2"), Ok(()), true), (Err(FAILED), false));
    }

    #[test]
    fn the_package_is_this_persons_alone_until_it_is_installed() {
      let dir = tempfile::tempdir().unwrap();
      let seen = dir.path().join("seen");
      // The first place does not take the file, the second does.
      let places = [dir.path().join("none"), dir.path().join("place")];
      std::fs::create_dir(&places[1]).unwrap();
      let look = format!("echo \"$# $1 $2 $(stat -c %a:%u \"$(dirname \"$3\")\" \"$3\" | tr '\\n' ' ')$(cat \"$3\")|$3\" >> '{}'", seen.display());
      for _ in 0..2 {
        super::super::deb::by_password(pkexec(&look), &places, b"the file", || panic!("asked in another way"), || true).unwrap();
      }
      let (seen, me) = (std::fs::read_to_string(&seen).unwrap(), std::os::unix::fs::MetadataExt::uid(&std::fs::metadata(dir.path()).unwrap()));
      let seen: Vec<_> = seen.lines().map(|line| line.split_once('|').unwrap()).collect();
      assert_eq!(seen.len(), 2);
      for (what, _) in &seen {
        assert_eq!(*what, format!("3 dpkg -i 700:{me} 600:{me} the file"));
      }
      assert_ne!(seen[0].1, seen[1].1);
      assert_eq!(std::fs::read_dir(&places[1]).unwrap().count(), 0);
      // No place at all: nobody is asked for a password.
      assert!(super::super::deb::by_password(pkexec("exit 0"), &places[..1], b"the file", || Ok(()), || true).is_err());
    }
  }
}
