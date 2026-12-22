// The safety code between two devices, as this one goes through it (dock-protocol.md 2). In memory: the app shut in
// the middle is a run that failed. Every run is counted before it begins and taken back when it ends well, so one
// that was stopped, or a kill of the app, counts too.

use std::time::{Duration, Instant};

use base64::{engine::general_purpose::STANDARD_NO_PAD as B64, Engine};
use serde::{de::DeserializeOwned, Serialize};
use serde_json::{json, Value};
use vocorum_dock::sas::{Accepter, Confirmed, DeviceInfo, Established, MacMsg, Starter, StarterWaiting, Verified};

const LONG: Duration = Duration::from_secs(10 * 60);

enum Step {
  Starter(Starter),
  Waiting(StarterWaiting),
  Accepter(Accepter),
  Codes(Established),
  Pressed(Confirmed),
  Done(Verified),
}

pub struct Run {
  step: Option<Step>,
  pub starts: bool,
  began: Instant,
  /// The other device's proof can come before he pressed here.
  proof: Option<MacMsg>,
  key_package: Option<Vec<u8>>,
  /// The answering device has checked and kept this one's key: only then is the group made, or it could not join.
  pub kept: bool,
}

fn read<T: DeserializeOwned>(v: &Value, k: &str) -> Result<T, String> {
  serde_json::from_value(v[k].clone()).map_err(|_| "broken-step: unreadable".into())
}

fn step(k: &str, v: impl Serialize) -> Value {
  json!({ k: v })
}

impl Run {
  fn new(step: Step, starts: bool) -> Self {
    Self { step: Some(step), starts, began: Instant::now(), proof: None, key_package: None, kept: false }
  }

  pub fn start(dock: &str, me: DeviceInfo) -> (Self, Value) {
    let (starter, start) = Starter::new(dock, me);
    (Self::new(Step::Starter(starter), true), step("start", start))
  }

  pub fn answer(dock: &str, me: DeviceInfo, own: bool, said: &Value) -> Result<(Self, Value), String> {
    let start: vocorum_dock::sas::Start = read(said, "start")?;
    if start.dock != dock {
      return Err("broken-step: another dock".into());
    }
    let (accepter, accept) = Accepter::on_start(start, me, own).map_err(|e| format!("wrong-proof: {e}"))?;
    Ok((Self::new(Step::Accepter(accepter), false), step("accept", accept)))
  }

  /// The other device's next step, and what goes back. An error ends the run as failed.
  pub fn take(&mut self, said: &Value) -> Result<Option<Value>, String> {
    let fail = |e: vocorum_dock::sas::SasError| format!("wrong-proof: {e}");
    if said.get("stop").is_some() {
      return Err("stopped-there".into());
    }
    if said.get("kept").is_some() {
      self.kept = matches!(self.step, Some(Step::Pressed(_) | Step::Done(_)));
      return Ok(None);
    }
    if said.get("mac").is_some() {
      if self.proof.is_some() || !matches!(self.step, Some(Step::Codes(_) | Step::Pressed(_))) {
        return Err("broken-step: a proof out of turn".into());
      }
      self.proof = Some(read(said, "mac")?);
      if let Some(kp) = said["keyPackage"].as_str() {
        self.key_package = Some(B64.decode(kp).map_err(|_| "broken-step: unreadable")?);
      }
      return self.settle().map(|_| None);
    }
    match self.step.take() {
      Some(Step::Starter(s)) => {
        let (waiting, key) = s.on_accept(read(said, "accept")?).map_err(fail)?;
        self.step = Some(Step::Waiting(waiting));
        Ok(Some(step("key", key)))
      }
      Some(Step::Waiting(s)) => {
        self.step = Some(Step::Codes(s.on_key(read(said, "key")?).map_err(fail)?));
        Ok(None)
      }
      Some(Step::Accepter(s)) => {
        let (codes, key) = s.on_key(read(said, "key")?).map_err(fail)?;
        self.step = Some(Step::Codes(codes));
        Ok(Some(step("key", key)))
      }
      _ => Err("broken-step: a step out of turn".into()),
    }
  }

  /// He pressed "they match". `key_package`: what the answering device sends along, for the group the other one makes.
  pub fn matched(&mut self, key_package: Option<Vec<u8>>) -> Result<Value, String> {
    let codes = match self.step.take() {
      Some(Step::Codes(codes)) => codes,
      other => {
        self.step = other;
        return Err("no-codes".into());
      }
    };
    let (pressed, mac) = codes.confirm_match();
    self.step = Some(Step::Pressed(pressed));
    self.settle()?;
    let mut out = step("mac", mac);
    if let Some(kp) = key_package {
      out["keyPackage"] = B64.encode(kp).into();
    }
    Ok(out)
  }

  // Both pressed and both proofs are here: only now is the other device's key known to be its own.
  fn settle(&mut self) -> Result<(), String> {
    if !matches!(self.step, Some(Step::Pressed(_))) || self.proof.is_none() {
      return Ok(());
    }
    let (Some(Step::Pressed(pressed)), Some(proof)) = (self.step.take(), self.proof.take()) else { return Ok(()) };
    self.step = Some(Step::Done(pressed.on_mac(proof).map_err(|e| format!("wrong-proof: {e}"))?));
    Ok(())
  }

  pub fn done(&self) -> Option<&Verified> {
    match &self.step {
      Some(Step::Done(v)) => Some(v),
      _ => None,
    }
  }

  pub fn key_package(&self) -> Option<&[u8]> {
    self.key_package.as_deref()
  }

  pub fn over(&self) -> bool {
    self.done().is_none() && self.began.elapsed() > LONG
  }

  /// What the page shows. "The other device" has no name yet: only sealed messages carry one.
  pub fn shown(&self) -> Value {
    match &self.step {
      Some(Step::Codes(c)) => {
        let codes = c.codes();
        json!({ "step": "compare", "emoji": codes.emoji, "decimals": [codes.decimals.0, codes.decimals.1, codes.decimals.2] })
      }
      Some(Step::Pressed(_)) => json!({ "step": "waits" }),
      Some(Step::Done(_)) => json!({ "step": "matched" }),
      _ => json!({ "step": "begins" }),
    }
  }
}
