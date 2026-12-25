//! A wrong word is underlined while it is typed, and the field's own menu has the right ones. Off until asked for on a Mac
//! and on Linux; Windows, the iPhone and the iPad do it by themselves. It only marks: what is typed goes to agents as
//! commands and code, so nothing here may change a letter of it.

use tauri::{Builder, Wry};

/// Called once, before the first web view is made.
pub fn start(builder: Builder<Wry>) -> Builder<Wry> {
  #[cfg(target_os = "macos")]
  register();
  #[cfg(target_os = "linux")]
  let builder = builder.plugin(tauri::plugin::Builder::<Wry>::new("spelling").on_webview_ready(check()).build());
  builder
}

/// What WebKit reads at its first use (its TextCheckerMac.mm). Without a choice of its own it follows the Mac's: curly
/// quotes, a long dash for "--" and the person's abbreviations came into the text with the check off too, and correction
/// comes with the check.
#[cfg(target_os = "macos")]
const DEFAULTS: [(&str, bool); 5] = [
  ("WebContinuousSpellCheckingEnabled", true),
  ("WebAutomaticSpellingCorrectionEnabled", false),
  ("WebAutomaticQuoteSubstitutionEnabled", false),
  ("WebAutomaticDashSubstitutionEnabled", false),
  ("WebAutomaticTextReplacementEnabled", false),
];

/// Registered, not set: a choice made in the field's menu is kept by WebKit under the same names and goes before these.
#[cfg(target_os = "macos")]
fn register() {
  use objc2::runtime::AnyObject;
  use objc2_foundation::{NSDictionary, NSNumber, NSString, NSUserDefaults};
  let names = DEFAULTS.map(|(name, _)| NSString::from_str(name));
  let values = DEFAULTS.map(|(_, on)| NSNumber::new_bool(on));
  let all = NSDictionary::<NSString, AnyObject>::from_slices(&names.each_ref().map(|n| &**n), &values.each_ref().map(|v| -> &AnyObject { v }));
  unsafe { NSUserDefaults::standardUserDefaults().registerDefaults(&all) };
}

/// WebKitGTK keeps both for the whole app, so the first web view's context is given them for all: a second time would read
/// the dictionary again and forget the words he had it ignore. Reading it takes some 30 ms, so the window comes first.
#[cfg(target_os = "linux")]
fn check() -> impl FnMut(tauri::Webview<Wry>) + Send {
  use webkit2gtk::{WebContextExt, WebViewExt};
  let mut given = false;
  move |webview| {
    if std::mem::replace(&mut given, true) {
      return;
    }
    let _ = webview.with_webview(|webview| {
      let Some(context) = webview.inner().context() else { return };
      gtk::glib::idle_add_local_once(move || {
        let languages = languages(|name| std::env::var(name).ok());
        context.set_spell_checking_languages(&languages.iter().map(String::as_str).collect::<Vec<_>>());
        context.set_spell_checking_enabled(true);
      });
    });
  }
}

/// The languages the system speaks to him in, as gettext finds them. Never none: WebKitGTK then takes the first dictionary
/// it finds, of any language. Where the system names none, that of the app's own words. One without a dictionary is
/// passed over, and with none at all nothing is marked.
#[cfg(any(target_os = "linux", test))]
fn languages(var: impl Fn(&str) -> Option<String>) -> Vec<String> {
  let set = |name: &str| var(name).filter(|v| !v.is_empty());
  let mut found: Vec<String> = Vec::new();
  if let Some(locale) = ["LC_ALL", "LC_MESSAGES", "LANG"].into_iter().find_map(set).as_deref().and_then(language) {
    let more = set("LANGUAGE").unwrap_or_default();
    for one in more.split(':').filter_map(language).chain([locale]) {
      if !found.contains(&one) {
        found.push(one);
      }
    }
  }
  if found.is_empty() {
    found.push("en_US".into());
  }
  found
}

/// `de_AT.UTF-8@euro` is `de_AT`. None for C, POSIX and what is no language.
#[cfg(any(target_os = "linux", test))]
fn language(locale: &str) -> Option<String> {
  let name = locale.split(['.', '@']).next()?;
  let (language, country) = name.split_once('_').map_or((name, None), |(l, c)| (l, Some(c)));
  let good = matches!(language.len(), 2 | 3)
    && language.bytes().all(|b| b.is_ascii_lowercase())
    && country.is_none_or(|c| matches!(c.len(), 2 | 3) && c.bytes().all(|b| b.is_ascii_uppercase() || b.is_ascii_digit()));
  good.then(|| name.to_string())
}

#[cfg(test)]
mod tests {
  use super::*;

  fn of(vars: &[(&str, &str)]) -> Vec<String> {
    languages(|name| vars.iter().find(|(n, _)| *n == name).map(|(_, v)| v.to_string()))
  }

  #[test]
  fn the_languages_are_the_systems() {
    assert_eq!(of(&[("LANG", "en_GB.UTF-8")]), ["en_GB"]);
    assert_eq!(of(&[("LANG", "en_GB.UTF-8"), ("LC_MESSAGES", "de_AT.UTF-8@euro")]), ["de_AT"]);
    assert_eq!(of(&[("LANG", "en_GB.UTF-8"), ("LC_MESSAGES", "de_AT"), ("LC_ALL", "fr_FR.UTF-8")]), ["fr_FR"]);
    // Set but empty is not set.
    assert_eq!(of(&[("LC_ALL", ""), ("LANG", "nl")]), ["nl"]);
    assert_eq!(of(&[("LANG", "de_DE.UTF-8"), ("LANGUAGE", "de_AT:de:en_GB:de")]), ["de_AT", "de", "en_GB", "de_DE"]);
    assert_eq!(of(&[("LANG", "es_419.UTF-8")]), ["es_419"]);
  }

  #[test]
  fn a_system_that_names_no_language_has_the_apps_own() {
    for vars in [&[][..], &[("LANG", "C")], &[("LANG", "C.UTF-8"), ("LANGUAGE", "")], &[("LC_ALL", "POSIX"), ("LANG", "de_DE.UTF-8")], &[("LANG", "C.UTF-8"), ("LANGUAGE", "de")], &[("LANG", "../x")], &[("LANG", "_")]] {
      assert_eq!(of(vars), ["en_US"], "{vars:?}");
    }
  }

  #[cfg(target_os = "macos")]
  #[test]
  fn the_check_and_nothing_that_changes_words_is_registered_and_not_set() {
    use objc2_foundation::{NSProcessInfo, NSRegistrationDomain, NSString, NSUserDefaults};
    register();
    let defaults = NSUserDefaults::standardUserDefaults();
    let registered = unsafe { defaults.volatileDomainForName(NSRegistrationDomain) };
    let kept = defaults.persistentDomainForName(&NSProcessInfo::processInfo().processName());
    for (name, on) in DEFAULTS {
      let key = NSString::from_str(name);
      assert!(registered.objectForKey(&key).is_some(), "{name}");
      assert!(kept.as_ref().is_none_or(|kept| kept.objectForKey(&key).is_none()), "{name}");
      assert_eq!(defaults.boolForKey(&key), on, "{name}");
    }
    assert_eq!(DEFAULTS.iter().filter(|(_, on)| *on).map(|(name, _)| *name).collect::<Vec<_>>(), ["WebContinuousSpellCheckingEnabled"]);
  }
}
