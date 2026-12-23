// What the publisher says of the app's versions, on a hub that takes them from him: one list, signed with the key of the
// interface (bundles.rs), which the hub hands on as it is. The update's own signature proves the file and its version for
// ever, also of a version he has withdrawn; only the list says that. A hub with releases of its own has none.

use std::collections::{BTreeMap, BTreeSet};
use std::path::{Path, PathBuf};

use serde::{Deserialize, Serialize};

/// Before the JSON, so that a list is never read as an interface's manifest, nor one as a list.
const FIRST_LINE: &str = "vocorum-app-list-v1\n";

#[derive(Default, Deserialize)]
pub struct Signed {
  text: String,
  signature: String,
}

#[derive(Deserialize)]
struct List {
  source: String,
  app_number: u64,
  at: String,
  version: String,
  files: BTreeMap<String, File>,
  withdrawn: Vec<String>,
}

#[derive(Deserialize)]
struct File {
  signature: String,
}

fn read(key: &str, signed: &Signed) -> Result<List, String> {
  crate::bundles::signed(key, signed.text.as_bytes(), &signed.signature)?;
  let json = signed.text.strip_prefix(FIRST_LINE).ok_or("signed, but no list of versions")?;
  let list: List = serde_json::from_str(json).map_err(|e| format!("unreadable list: {e}"))?;
  if list.source != "vocorum" {
    return Err(format!("a list for {}", list.source));
  }
  Ok(list)
}

/// The newest list this app has read, and the hubs that have given it one, by their certificate.
#[derive(Default, Serialize, Deserialize)]
pub struct Seen {
  number: u64,
  /// When the publisher last signed one: the page says so when it is long ago.
  at: String,
  hubs: BTreeSet<String>,
}

fn file(dir: &Path) -> PathBuf {
  dir.join("app-list.json")
}

impl Seen {
  fn load(dir: &Path) -> Seen {
    std::fs::read(file(dir)).ok().and_then(|b| serde_json::from_slice(&b).ok()).unwrap_or_default()
  }

  /// When the publisher last signed a list, for a hub that takes its versions from him.
  pub fn at(dir: &Path, hub: &str) -> Option<String> {
    let seen = Seen::load(dir);
    (seen.hubs.contains(hub) && !seen.at.is_empty()).then_some(seen.at)
  }

  /// He paired this device with `hub` anew: it may have begun to make versions of its own. The newest list stays known.
  pub fn paired(dir: &Path, hub: &str) {
    let mut seen = Seen::load(dir);
    if seen.hubs.remove(hub) {
      if let Err(error) = seen.save(dir) {
        eprintln!("[vocorum] list of versions: {error}");
      }
    }
  }

  fn save(&self, dir: &Path) -> std::io::Result<()> {
    let new = file(dir).with_extension("new");
    std::fs::write(&new, serde_json::to_vec(self)?)?;
    std::fs::rename(new, file(dir))
  }
}

/// What this app is called among a release's files, as the hub looks it up (src/app-releases.ts, `update`).
pub fn system() -> Vec<String> {
  let os = if cfg!(target_os = "macos") { "darwin" } else { std::env::consts::OS };
  names(&format!("{os}-{}", std::env::consts::ARCH), tauri::utils::platform::bundle_type())
}

fn names(platform: &str, bundle: Option<tauri::utils::config::BundleType>) -> Vec<String> {
  use tauri::utils::config::BundleType::*;
  let plain = platform.to_string();
  match bundle {
    // The usual kind of its system is also listed under the plain name.
    Some(AppImage) => vec![format!("{platform}-appimage"), plain],
    Some(Nsis) => vec![format!("{platform}-nsis"), plain],
    Some(App) => vec![format!("{platform}-app"), plain],
    Some(Deb) => vec![format!("{platform}-deb")],
    Some(Rpm) => vec![format!("{platform}-rpm")],
    Some(Msi) => vec![format!("{platform}-msi")],
    _ => vec![plain],
  }
}

/// Reads what `hub` handed on, and whether it lets the offered version (its number, its signature) be installed.
/// The error is for the person. With nothing offered: the version the list names for this app, one of `system`, that is
/// newer than `running`. The hub fetches a file only once an app has asked for it, so that one is on its way.
pub fn allows(dir: &Path, key: &str, hub: &str, signed: Option<&Signed>, offered: Option<(&str, &str)>, system: &[String], running: &str) -> Result<Option<String>, String> {
  const NOTHING: &str = "Nothing was installed.";
  let mut seen = Seen::load(dir);
  let Some(signed) = signed else {
    // Without this a hub need only leave the list out to offer a withdrawn version.
    return if offered.is_some() && seen.hubs.contains(hub) { Err(format!("Your hub left out the publisher's list of versions. {NOTHING} If your hub makes its own versions now, pair this device again.")) } else { Ok(None) };
  };
  let list = read(key, signed).map_err(|error| {
    eprintln!("[vocorum] list of versions: {error}");
    format!("The list of versions from your hub is not the publisher's. {NOTHING}")
  })?;
  if list.app_number < seen.number {
    return Err(format!("Your hub gave an older list of versions than before. {NOTHING}"));
  }
  if list.app_number > seen.number || !seen.hubs.contains(hub) {
    seen.number = list.app_number;
    seen.at = list.at;
    seen.hubs.insert(hub.into());
    seen.save(dir).map_err(|error| format!("The list of versions could not be kept: {error}. {NOTHING}"))?;
  }
  let Some((version, signature)) = offered else {
    let ours = system.iter().any(|s| list.files.contains_key(s)) && !list.withdrawn.contains(&list.version);
    return Ok(Some(list.version).filter(|v| ours && crate::bundles::newer(v, running)));
  };
  if list.withdrawn.iter().any(|v| v == version) {
    return Err(format!("Version {version} was withdrawn. {NOTHING}"));
  }
  if list.version != version || !list.files.values().any(|f| f.signature.trim() == signature.trim()) {
    return Err(format!("Version {version} is not on the publisher's list. {NOTHING}"));
  }
  Ok(None)
}

#[cfg(test)]
mod tests {
  use super::*;
  use base64::{engine::general_purpose::STANDARD as B64, Engine};
  use ed25519_dalek::{Signer, SigningKey};

  const OURS: [u8; 32] = [7; 32];
  const NEW: Option<(&str, &str)> = Some(("0.3.0", "sig-030"));

  fn key() -> String {
    B64.encode(SigningKey::from_bytes(&OURS).verifying_key().as_bytes())
  }
  fn sign(by: [u8; 32], text: String) -> Signed {
    let signature = B64.encode(SigningKey::from_bytes(&by).sign(text.as_bytes()).to_bytes());
    Signed { text, signature }
  }
  fn list(number: u64, version: &str, withdrawn: &[&str]) -> Signed {
    let files = serde_json::json!({ "linux-x86_64": { "name": "a", "size": 1, "sha256": "", "signature": "sig-030\n" } });
    let json = serde_json::json!({ "source": "vocorum", "hub_number": 1, "app_number": number, "at": format!("day {number}"), "version": version, "notes": "", "pub_date": "", "files": files, "withdrawn": withdrawn });
    sign(OURS, format!("{FIRST_LINE}{json}"))
  }
  struct Dir(PathBuf);
  impl Dir {
    fn new(name: &str) -> Dir {
      let dir = std::env::temp_dir().join(format!("vocorum-app-list-{name}-{}", std::process::id()));
      std::fs::create_dir_all(&dir).unwrap();
      Dir(dir)
    }
    fn ask(&self, hub: &str, signed: Option<Signed>, offered: Option<(&str, &str)>) -> Result<Option<String>, String> {
      self.ask_as("linux-x86_64", "0.2.102", hub, signed, offered)
    }
    fn ask_as(&self, system: &str, running: &str, hub: &str, signed: Option<Signed>, offered: Option<(&str, &str)>) -> Result<Option<String>, String> {
      allows(&self.0, &key(), hub, signed.as_ref(), offered, &[system.into()], running)
    }
  }
  impl Drop for Dir {
    fn drop(&mut self) {
      let _ = std::fs::remove_dir_all(&self.0);
    }
  }

  #[test]
  fn a_version_the_list_names_is_installed_and_a_withdrawn_or_unnamed_one_is_not() {
    let dir = Dir::new("names");
    assert_eq!(dir.ask("a", Some(list(5, "0.3.0", &["0.2.100"])), NEW), Ok(None));
    assert!(dir.ask("a", Some(list(6, "0.3.0", &["0.3.0"])), NEW).unwrap_err().contains("withdrawn"));
    // A genuine one that he withdrew, and one in between.
    assert!(dir.ask("a", Some(list(6, "0.3.0", &["0.2.100"])), Some(("0.2.100", "sig-0100"))).unwrap_err().contains("withdrawn"));
    assert!(dir.ask("a", Some(list(6, "0.3.0", &[])), Some(("0.2.99", "sig-099"))).unwrap_err().contains("not on"));
    // Its number, and the file of another.
    assert!(dir.ask("a", Some(list(6, "0.3.0", &[])), Some(("0.3.0", "sig-099"))).unwrap_err().contains("not on"));
  }

  #[test]
  fn an_older_list_after_a_newer_one_is_refused_from_any_hub_and_the_same_one_is_not() {
    let dir = Dir::new("older");
    assert!(dir.ask("a", Some(list(5, "0.3.0", &[])), None).is_ok());
    assert_eq!(Seen::load(&dir.0).at, "day 5");
    assert_eq!(dir.ask("a", Some(list(5, "0.3.0", &[])), NEW), Ok(None));
    for hub in ["a", "b"] {
      assert!(dir.ask(hub, Some(list(4, "0.3.0", &[])), NEW).unwrap_err().contains("older"));
    }
    assert_eq!(Seen::load(&dir.0).at, "day 5");
  }

  #[test]
  fn a_hub_that_gave_a_list_offers_nothing_without_one_and_a_hub_of_its_own_releases_does() {
    let dir = Dir::new("without");
    assert_eq!(dir.ask("own", None, NEW), Ok(None));
    assert!(dir.ask("friend", Some(list(1, "0.3.0", &[])), None).is_ok());
    assert!(dir.ask("friend", None, NEW).unwrap_err().contains("left out"));
    assert_eq!(dir.ask("friend", None, None), Ok(None));
    assert_eq!(dir.ask("own", None, NEW), Ok(None));
  }

  #[test]
  fn a_hub_that_begins_to_make_its_own_versions_is_believed_once_he_pairs_anew() {
    let dir = Dir::new("anew");
    assert!(dir.ask("friend", Some(list(5, "0.3.0", &[])), None).is_ok());
    assert!(dir.ask("friend", None, NEW).unwrap_err().contains("pair this device again"));
    Seen::paired(&dir.0, "friend");
    assert_eq!(dir.ask("friend", None, NEW), Ok(None));
    assert!(dir.ask("friend", Some(list(4, "0.3.0", &[])), NEW).unwrap_err().contains("older"));
  }

  #[test]
  fn when_he_last_signed_is_said_only_for_a_hub_that_takes_its_versions_from_him() {
    let dir = Dir::new("at");
    assert!(dir.ask("friend", Some(list(5, "0.3.0", &[])), None).is_ok());
    assert_eq!(Seen::at(&dir.0, "friend").as_deref(), Some("day 5"));
    assert_eq!(Seen::at(&dir.0, "own"), None);
  }

  #[test]
  fn an_app_goes_by_the_names_the_hub_looks_it_up_under() {
    use tauri::utils::config::BundleType::*;
    let of = |bundle| names("windows-x86_64", bundle).join(" ");
    assert_eq!(of(Some(Nsis)), "windows-x86_64-nsis windows-x86_64");
    assert_eq!(of(Some(Msi)), "windows-x86_64-msi");
    assert_eq!(of(None), "windows-x86_64");
    assert_eq!(names("darwin-aarch64", Some(App)).join(" "), "darwin-aarch64-app darwin-aarch64");
  }

  #[test]
  fn a_newer_version_for_this_app_that_the_hub_does_not_offer_yet_is_on_its_way() {
    let dir = Dir::new("way");
    let ask = |system, running, withdrawn: &[&str]| dir.ask_as(system, running, "a", Some(list(5, "0.3.0", withdrawn)), None).unwrap();
    assert_eq!(ask("linux-x86_64", "0.2.102", &[]), Some("0.3.0".into()));
    assert_eq!(ask("linux-x86_64", "0.3.0", &[]), None);
    assert_eq!(ask("linux-x86_64", "0.3.1", &[]), None);
    assert_eq!(ask("windows-x86_64", "0.2.102", &[]), None);
    assert_eq!(ask("linux-x86_64", "0.2.102", &["0.3.0"]), None);
  }

  #[test]
  fn only_the_publishers_own_list_is_one() {
    let dir = Dir::new("whose");
    let good = list(5, "0.3.0", &[]);
    let not_a_list = "not the publisher's";
    assert!(dir.ask("a", Some(sign([8; 32], good.text.clone())), NEW).unwrap_err().contains(not_a_list));
    assert!(dir.ask("a", Some(Signed { text: good.text.replace("0.3.0", "0.3.1"), signature: good.signature.clone() }), NEW).unwrap_err().contains(not_a_list));
    // Signed by him, but another thing: an interface's manifest, or a list of something else.
    let json = good.text.strip_prefix(FIRST_LINE).unwrap().to_string();
    assert!(dir.ask("a", Some(sign(OURS, json.clone())), NEW).unwrap_err().contains(not_a_list));
    assert!(dir.ask("a", Some(sign(OURS, format!("{FIRST_LINE}{}", json.replace("\"vocorum\"", "\"other\"")))), NEW).unwrap_err().contains(not_a_list));
    // And his list is no interface.
    assert!(crate::bundles::verify(&key(), good.text.as_bytes(), &good.signature).is_err());
    assert_eq!(Seen::load(&dir.0).number, 0);
  }
}
