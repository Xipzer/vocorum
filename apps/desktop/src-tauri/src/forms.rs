//! In which form each photo of the phone's library goes up: as it is, or made smaller for a slow line (Smaller.swift). The page
//! says which with each try, by the line he has just then.
//!
//! What has begun at the hub goes on in the form it began in, whatever the page says by then, also after a new start of the
//! app: another form is another file, so the hub would have two uploads by the page's one name for it, and what went up of
//! the first was for nothing. So the form is written down here by that name from when the hub knows of the upload until it is
//! whole or he takes it back. The same photo made again in the same form is the same bytes, and so the same upload (parts.rs).

#![cfg_attr(not(any(target_os = "ios", test)), allow(dead_code))]

use std::collections::{BTreeMap, HashMap};
use std::path::{Path, PathBuf};
use std::sync::Mutex;
use std::time::{Duration, SystemTime, UNIX_EPOCH};

use serde::{Deserialize, Serialize};

use crate::in_order::{locked, At, Locked};

/// iOS may bring one to its end with the app away, and nobody says so here. The hub keeps an unfinished one for a day.
const KEPT: Duration = Duration::from_secs(7 * 24 * 3600);

/// None: as it is in the library, a HEIC as JPEG.
#[derive(Clone, Copy, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Form {
  /// The longer side of a larger one, in pixels.
  pub longest: Option<u32>,
  /// Of the JPEG made then, in hundredths.
  quality: u8,
}

impl Form {
  pub fn of(longest: Option<u32>, quality: Option<f64>) -> Form {
    let longest = longest.filter(|n| *n > 0);
    let quality = quality.filter(|q| q.is_finite()).unwrap_or(0.8).clamp(0.1, 1.0);
    Form { longest, quality: longest.map_or(0, |_| (quality * 100.0).round() as u8) }
  }

  pub fn quality(self) -> f64 {
    f64::from(self.quality) / 100.0
  }

  /// A photo in this form, as one word for what is prepared (ready.rs), and back.
  pub fn mark(self, id: &str) -> String {
    match self.longest {
      Some(longest) => format!("{id} {longest} {}", self.quality),
      None => id.into(),
    }
  }

  pub fn read(mark: &str) -> (&str, Form) {
    let mut parts = mark.split(' ');
    let id = parts.next().unwrap_or_default();
    match (parts.next().and_then(|n| n.parse().ok()), parts.next().and_then(|n| n.parse().ok())) {
      (Some(longest), Some(quality)) => (id, Form { longest: Some(longest), quality }),
      _ => (id, Form::default()),
    }
  }
}

/// The longer side of each photo the page has been shown of the library; 0 for what always goes up as it is, a film or a PNG.
/// The page names one form for all that lies in the message boxes, and none for these as it sends them: without this each was
/// read out and hashed a second time after Send, and again each time the line changed.
#[derive(Default)]
pub struct Shown(Mutex<HashMap<String, u64>>);

impl Shown {
  /// `items`: photos and films as the page gets them. One without a size (Picker.swift) is not known here.
  pub fn add(&self, items: &[serde_json::Value]) {
    let longer = |item: &serde_json::Value| {
      let photo = item["kind"] == "image" && item["name"].as_str().is_some_and(|name| name.to_ascii_lowercase().ends_with(".jpg"));
      if photo { item["width"].as_u64().max(item["height"].as_u64()).filter(|side| *side > 0) } else { Some(0) }
    };
    let known = items.iter().filter_map(|item| Some((item["id"].as_str()?.to_string(), longer(item)?)));
    self.0.lock().unwrap_or_else(|e| e.into_inner()).extend(known);
  }

  /// `wanted`, where that makes another file of it.
  pub fn form(&self, id: &str, wanted: Form) -> Form {
    let side = self.0.lock().unwrap_or_else(|e| e.into_inner()).get(id).copied();
    if side.zip(wanted.longest).is_some_and(|(side, longest)| side <= u64::from(longest)) { Form::default() } else { wanted }
  }
}

pub struct Forms {
  file: PathBuf,
  /// By the page's name for the upload, with the second it began.
  begun: Mutex<BTreeMap<String, (Form, u64)>>,
}

impl Forms {
  pub fn new(dir: &Path) -> Forms {
    let file = dir.join("photo-forms.json");
    let begun = std::fs::read(&file).ok().and_then(|text| serde_json::from_slice(&text).ok()).unwrap_or_default();
    Forms { file, begun: Mutex::new(begun) }
  }

  fn begun(&self) -> Locked<'_, BTreeMap<String, (Form, u64)>> {
    locked(At::Forms, &self.begun)
  }

  fn write(&self, begun: &BTreeMap<String, (Form, u64)>) {
    let written = if begun.is_empty() {
      std::fs::remove_file(&self.file).or_else(|e| if e.kind() == std::io::ErrorKind::NotFound { Ok(()) } else { Err(e) }).map_err(|e| e.to_string())
    } else {
      serde_json::to_vec(begun).map_err(|e| e.to_string()).and_then(|text| crate::secrets::write_private(&self.file, &text))
    };
    if let Err(error) = written {
      eprintln!("[vocorum] the forms of the photos under way are not written down: {error}");
    }
  }

  /// The form this upload goes up in: the one it began in, or `wanted`.
  pub fn goes(&self, name: &str, wanted: Form) -> Form {
    self.begun().get(name).map_or(wanted, |(form, _)| *form)
  }

  /// The hub knows of it.
  pub fn begins(&self, name: &str, form: Form) {
    let now = SystemTime::now().duration_since(UNIX_EPOCH).unwrap_or_default().as_secs();
    let mut begun = self.begun();
    if begun.contains_key(name) {
      return;
    }
    begun.retain(|_, (_, at)| at.saturating_add(KEPT.as_secs()) > now);
    begun.insert(name.into(), (form, now));
    self.write(&begun);
  }

  /// Whole, or not wanted any more.
  pub fn over(&self, name: &str) {
    let mut begun = self.begun();
    if begun.remove(name).is_some() {
      self.write(&begun);
    }
  }

  pub fn empty(&self) {
    let mut begun = self.begun();
    begun.clear();
    self.write(&begun);
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn what_goes_up_as_it_is_has_no_form() {
    let (shown, small) = (Shown::default(), Form::of(Some(3840), Some(0.8)));
    let item = |id: &str, kind: &str, name: &str, width: u32, height: u32| serde_json::json!({ "id": id, "kind": kind, "name": name, "width": width, "height": height });
    shown.add(&[
      item("film", "video", "a.mov", 3840, 2160),
      item("shot", "image", "a.png", 1320, 6000),
      item("fits", "image", "a.jpg", 2880, 3840),
      item("large", "image", "a.JPG", 4536, 8064),
      item("picked", "image", "a.jpg", 0, 0),
    ]);
    let forms = ["film", "shot", "fits", "large", "picked", "never shown"].map(|id| shown.form(id, small));
    assert_eq!(forms, [Form::default(), Form::default(), Form::default(), small, small, small]);
    assert_eq!(shown.form("fits", Form::of(Some(2560), Some(0.8))), Form::of(Some(2560), Some(0.8)));
    assert_eq!(shown.form("large", Form::default()), Form::default());
  }

  #[test]
  fn what_has_begun_goes_on_in_its_form_also_after_a_new_start_until_it_is_whole() {
    let dir = std::env::temp_dir().join(format!("vocorum-forms-{}", std::process::id()));
    let _ = std::fs::remove_dir_all(&dir);
    let (large, small) = (Form::of(None, None), Form::of(Some(3840), Some(0.8)));
    let forms = Forms::new(&dir);
    // Not at the hub yet: as the page says now.
    assert_eq!((forms.goes("a", large), forms.goes("a", small)), (large, small));
    forms.begins("a", large);
    forms.begins("b", small);
    // A later try of it says nothing new.
    forms.begins("a", small);
    let forms = Forms::new(&dir);
    assert_eq!((forms.goes("a", small), forms.goes("b", large)), (large, small));
    assert_eq!(forms.goes("b", Form::of(Some(2560), Some(0.7))), small);
    forms.over("a");
    assert_eq!((forms.goes("a", small), Forms::new(&dir).goes("a", small)), (small, small));
    forms.over("b");
    assert_eq!(std::fs::read_dir(&dir).unwrap().count(), 0);
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn one_that_nobody_said_the_end_of_is_forgotten_in_the_end() {
    let dir = std::env::temp_dir().join(format!("vocorum-forms-old-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let small = Form::of(Some(3840), None);
    std::fs::write(dir.join("photo-forms.json"), serde_json::to_vec(&BTreeMap::from([("old", (small, 1_000_000u64))])).unwrap()).unwrap();
    let forms = Forms::new(&dir);
    assert_eq!(forms.goes("old", Form::default()), small);
    forms.begins("new", small);
    assert_eq!((forms.goes("old", Form::default()), forms.goes("new", Form::default())), (Form::default(), small));
    std::fs::remove_dir_all(dir).unwrap();
  }

  #[test]
  fn a_form_is_read_as_it_was_marked() {
    let small = Form::of(Some(3840), Some(0.8));
    assert_eq!((small.mark("QUJD-_x"), small.quality()), ("QUJD-_x 3840 80".into(), 0.8));
    for form in [small, Form::default(), Form::of(Some(2048), Some(7.0))] {
      assert_eq!(Form::read(&form.mark("pick-1")), ("pick-1", form));
    }
    assert_eq!((Form::of(Some(0), Some(0.5)), Form::of(None, Some(0.5)), Form::of(Some(9), Some(f64::NAN)).quality()), (Form::default(), Form::default(), 0.8));
  }
}
