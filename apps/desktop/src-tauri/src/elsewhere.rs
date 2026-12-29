// The hub on another computer (R046). When the one it runs on is gone, its owner can let a second one take over from
// the newest copy: the same name, certificate and devices at another address. The hub in charge tells its apps the
// other address beforehand; this file keeps it, and says when to go there.
//
// Two hubs may both answer: a computer that was only cut off comes back. So each hub has a number (the epoch), every
// take-over a higher one, and the app never goes to a hub whose number is not higher than the highest it has seen.
// From there it comes back in the same way: the other one is then the first.
//
// Nobody told the app beforehand when the hub was brought back from a backup on a new computer. Its name leads there once
// its owner has given it to that computer, and a name leads to one place: with the hub's certificate there, that is it.

use std::path::{Path, PathBuf};
use std::time::Duration;

use serde::{Deserialize, Serialize};

use crate::hub::{Hub, HubConfig};
use crate::secrets;

/// Without the hub for this long, the other computer is asked as well.
pub const FIRST_ASK: Duration = Duration::from_secs(3);
pub const AGAIN: Duration = Duration::from_secs(15);
/// While this hub answers but says that it is not in charge.
pub const AGAIN_HERE: Duration = Duration::from_secs(60);
const ANSWER: Duration = Duration::from_secs(5);
const PATH: &str = "/hub/in-charge";

#[derive(Clone, Debug, PartialEq, Serialize, Deserialize)]
pub struct Place {
  pub address: String,
  pub port: u16,
}

impl Place {
  pub fn of(config: &HubConfig) -> Place {
    Place { address: config.address.clone(), port: config.port }
  }
}

/// What a hub says of itself. `others`: where else it may run, told only to a device that is signed in.
#[derive(Clone, Debug, Deserialize)]
pub struct Said {
  pub epoch: u64,
  pub in_charge: bool,
  pub others: Option<Vec<Place>>,
}

#[derive(Clone, Debug, Default, PartialEq, Serialize, Deserialize)]
pub struct Known {
  /// Which hub this is about: the hash of its CA.
  hub: String,
  /// The highest number of a hub that said it is in charge, and where that one was.
  epoch: u64,
  at: Option<Place>,
  /// Every place it may run, this one too.
  others: Vec<Place>,
}

impl Known {
  fn file(dir: &Path) -> PathBuf {
    dir.join("elsewhere.json")
  }

  pub fn load(dir: &Path, config: &HubConfig) -> Known {
    let kept = std::fs::read(Self::file(dir)).ok().and_then(|bytes| serde_json::from_slice::<Known>(&bytes).ok());
    kept.filter(|known| known.hub == config.ca_sha256).unwrap_or_else(|| Known { hub: config.ca_sha256.clone(), ..Default::default() })
  }

  pub fn save(&self, dir: &Path) {
    let _ = serde_json::to_vec(self).map(|bytes| secrets::write_private(&Self::file(dir), &bytes));
  }

  /// The hub at `here` answered. False: another one is in charge.
  pub fn learn(&mut self, here: &Place, said: &Said) -> bool {
    // Also one that has stepped back says where the hub is by now. Added: it need not know them all.
    if !said.in_charge {
      for place in said.others.iter().flatten() {
        if !self.others.contains(place) {
          self.others.push(place.clone());
        }
      }
    }
    // One that is not in charge can name the number of the one that is: that is the hub to go to, not one seen already.
    if !said.in_charge || said.epoch < self.epoch {
      return false;
    }
    (self.epoch, self.at) = (said.epoch, Some(here.clone()));
    if let Some(others) = &said.others {
      self.others = others.clone();
    }
    true
  }

  /// Another hub answered: whether the app goes there. Also to the one it knows to be in charge, when it is not there.
  pub fn takes(&self, place: &Place, said: &Said) -> bool {
    said.in_charge && (said.epoch > self.epoch || said.epoch == self.epoch && self.at.as_ref() == Some(place))
  }

  /// The hub's name leads to `place`, and it answers there. The name has decided between two: only one that says itself that
  /// it is not in charge, or is older than one already seen, is left alone.
  pub fn named(&self, said: &Said) -> bool {
    said.in_charge && said.epoch >= self.epoch
  }

  /// What is known once the app is there: the hub it left is one of the others now.
  pub fn moved(&self, from: &Place, to: &Place, said: &Said) -> Known {
    let mut others = self.others.clone();
    if !others.contains(from) {
      others.push(from.clone());
    }
    Known { hub: self.hub.clone(), epoch: said.epoch, at: Some(to.clone()), others }
  }

  pub fn others(&self, here: &Place) -> Vec<Place> {
    self.others.iter().filter(|place| *place != here).cloned().collect()
  }
}

/// The hub this app is signed in to. None: one that nobody can take over from says nothing of it.
pub async fn ask_here(hub: &Hub) -> Result<Option<Said>, ()> {
  let answer = tokio::time::timeout(ANSWER, async {
    let answer = hub.send(reqwest::Method::GET, PATH, Default::default(), Vec::new()).await.map_err(drop)?;
    match answer.status() {
      status if status.is_success() => answer.json::<Said>().await.map(Some).map_err(drop),
      reqwest::StatusCode::NOT_FOUND => Ok(None),
      _ => Err(()),
    }
  });
  answer.await.unwrap_or(Err(()))
}

/// The hub at `place`, by the same name and certificate. Nothing of this device is told to it. `None`: it answers, and
/// nobody can take over from it.
async fn at(config: &HubConfig, place: &Place, dir: &Path) -> Option<(HubConfig, Option<Said>)> {
  let config = HubConfig { address: place.address.clone(), port: place.port, ..config.clone() };
  let hub = Hub::new(config, dir).ok()?;
  let said = tokio::time::timeout(ANSWER, async {
    let answer = hub.asked(|http| http.get(hub.url(PATH))).await.ok()?;
    match answer.status() {
      status if status.is_success() => answer.json::<Said>().await.ok().map(Some),
      reqwest::StatusCode::NOT_FOUND => Some(None),
      _ => None,
    }
  });
  Some((hub.config.clone(), said.await.ok()??))
}

pub async fn ask_there(config: &HubConfig, place: &Place, dir: &Path) -> Option<(HubConfig, Said)> {
  let (config, said) = at(config, place, dir).await?;
  Some((config, said?))
}

/// Where the hub's name leads by now, if not to where the app looks for it.
async fn by_name(config: &HubConfig) -> Option<Place> {
  let here: std::net::IpAddr = config.address.parse().ok()?;
  let found = tokio::time::timeout(ANSWER, tokio::net::lookup_host((config.name.as_str(), config.port))).await.ok()?.ok()?;
  let all: Vec<_> = found.map(|at| at.ip()).collect();
  if all.contains(&here) {
    return None;
  }
  all.into_iter().find(|ip| ip.is_ipv4() == here.is_ipv4()).map(|ip| Place { address: ip.to_string(), port: config.port })
}

/// The hub where its name leads now, if it answers there with its certificate.
pub async fn ask_name(config: &HubConfig, known: &Known, dir: &Path) -> Option<(HubConfig, Place, Said)> {
  let place = by_name(config).await?;
  let (config, said) = at(config, &place, dir).await?;
  let said = said.unwrap_or(Said { epoch: known.epoch, in_charge: true, others: None });
  known.named(&said).then_some((config, place, said))
}

#[cfg(test)]
mod tests {
  use super::*;

  fn place(address: &str) -> Place {
    Place { address: address.into(), port: 8443 }
  }
  fn said(epoch: u64, in_charge: bool, others: Option<Vec<Place>>) -> Said {
    Said { epoch, in_charge, others }
  }

  #[test]
  fn only_a_hub_in_charge_with_a_higher_number_is_gone_to() {
    let (first, second) = (place("192.0.2.1"), place("192.0.2.2"));
    let mut known = Known::default();
    assert!(known.learn(&first, &said(4, true, Some(vec![first.clone(), second.clone()]))));
    assert_eq!(known.others(&first), [second.clone()]);
    // A copy that runs beside it, one that was started and is not in charge, an old one.
    for there in [said(4, true, None), said(5, false, None), said(3, true, None)] {
      assert!(!known.takes(&second, &there), "{there:?}");
    }
    let there = said(5, true, None);
    assert!(known.takes(&second, &there));
    // At the second: the first comes back as it was, and later in charge again.
    let known = known.moved(&first, &second, &there);
    assert_eq!(known.others(&second), [first.clone()]);
    assert!(!known.takes(&first, &said(4, true, None)));
    assert!(!known.takes(&first, &said(5, true, None)));
    assert!(known.takes(&first, &said(6, true, None)));
    // Still at the first all the same: from there it finds the second.
    assert_eq!(known.others(&first), [second.clone()]);
    assert!(known.takes(&second, &there));
    assert_eq!(known.moved(&second, &first, &said(6, true, None)).others(&first), [second]);
  }

  #[test]
  fn the_first_says_the_number_of_the_second_before_it_stops() {
    let (first, second) = (place("192.0.2.1"), place("192.0.2.2"));
    let mut known = Known::default();
    known.learn(&first, &said(1, true, Some(vec![first.clone(), second.clone()])));
    assert!(!known.learn(&first, &said(2, false, None)));
    assert!(known.takes(&second, &said(2, true, None)));
  }

  #[test]
  fn a_hub_with_a_lower_number_than_seen_is_not_in_charge_whatever_it_says() {
    let (here, other) = (place("192.0.2.1"), place("192.0.2.2"));
    let mut known = Known { epoch: 6, ..Default::default() };
    assert!(!known.learn(&here, &said(5, true, Some(vec![other]))));
    assert_eq!((known.epoch, known.others.len()), (6, 0));
    assert!(!known.learn(&here, &said(7, false, None)));
  }

  #[test]
  fn where_the_name_leads_the_hub_needs_no_higher_number_but_is_never_an_older_one() {
    let (old, new) = (place("192.0.2.1"), place("192.0.2.2"));
    let mut known = Known::default();
    assert!(known.named(&said(0, true, None)));
    known.learn(&old, &said(4, true, None));
    assert!(known.named(&said(4, true, None)) && known.named(&said(5, true, None)));
    assert!(!known.named(&said(3, true, None)) && !known.named(&said(5, false, None)));
    let known = known.moved(&old, &new, &said(4, true, None));
    // The old computer comes on again: nobody goes back to it.
    assert!(!known.takes(&old, &said(4, true, None)));
  }

  #[test]
  fn a_hub_that_stepped_back_says_where_it_is_now() {
    let (old, new) = (place("192.0.2.1"), place("192.0.2.2"));
    let mut known = Known::default();
    assert!(!known.learn(&old, &said(2, false, Some(vec![new.clone()]))));
    assert_eq!(known.others(&old), vec![new.clone()]);
    assert!(known.takes(&new, &said(2, true, None)));
  }

  #[tokio::test]
  async fn a_name_that_leads_where_the_app_looks_already_is_no_other_place() {
    let config = |address: &str| HubConfig { name: "localhost".into(), address: address.into(), port: 8443, ca_der: "".into(), ca_sha256: "".into(), key_id: "".into(), device_id: "".into(), device_name: "".into(), signed_out: false, approval_tag: None, key_entry: None };
    assert_eq!(by_name(&config("127.0.0.1")).await, None);
    assert_eq!(by_name(&config("192.0.2.1")).await, Some(place("127.0.0.1")));
  }

  #[test]
  fn what_is_known_is_of_one_hub() {
    let dir = std::env::temp_dir().join(format!("vocorum-elsewhere-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let config = |ca: &str| HubConfig { name: "hub".into(), address: "192.0.2.1".into(), port: 1, ca_der: "".into(), ca_sha256: ca.into(), key_id: "".into(), device_id: "".into(), device_name: "".into(), signed_out: false, approval_tag: None, key_entry: None };
    let mut known = Known::load(&dir, &config("one"));
    known.learn(&Place::of(&config("one")), &said(2, true, Some(vec![place("192.0.2.2")])));
    known.save(&dir);
    assert_eq!(Known::load(&dir, &config("one")), known);
    assert_eq!(Known::load(&dir, &config("two")).epoch, 0);
    std::fs::remove_dir_all(dir).unwrap();
  }
}
