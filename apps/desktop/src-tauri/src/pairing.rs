// Pairing with no terminal (Add a device): a code typed in, a QR code scanned, or a link handed over
// from a signed-in browser on the same device. The page's first screen calls `pair_by_code` and
// `scan_qr`; `pair` (lib.rs) takes what the scanner read or a vocorum://pair link.
//
// A typed code carries no certificate fingerprint, so the hub is found and trusted on first use:
// each place it may be is asked for GET http://<host>:<setup port>/vocorum-hub.json (the hub's plain
// enrolment port), and the CA fetched from the same place must match the fingerprint it states. A hub
// this app knew must also match the CA it pinned. Places, in order: the name he typed (the "Hub name"
// field), and then nowhere else; or the hub this app knew and, on a computer, this one and its online Tailscale peers.
// Errors start with a fixed word the page reads: hub-not-found, NOT_ON_TAILNET, HUB_UNREACHABLE, NOT_A_HUB, NO_NETWORK,
// CERT_MISMATCH, HUB_TOO_OLD, BAD_CODE (with the hub's own words), NO_CAMERA, CAMERA_DENIED.

use std::time::Duration;

use serde::Deserialize;

use crate::hub::{HubConfig, PairLink};

/// The setup ports a hub may be on when nothing else is known, the newest first. All are asked, side by side. The page
/// (pair-link.ts) reads the same file.
fn setup_ports() -> &'static [u16] {
  #[derive(Deserialize)]
  struct Usual {
    setup: u16,
  }
  static PORTS: std::sync::LazyLock<Vec<u16>> = std::sync::LazyLock::new(|| {
    let usual: Vec<Usual> = serde_json::from_str(include_str!("../../../../src/hub-ports.json")).expect("hub-ports.json is a list of ports");
    usual.iter().map(|u| u.setup).collect()
  });
  &PORTS
}

#[derive(Deserialize)]
#[serde(rename_all = "camelCase")]
struct HubInfo {
  name: String,
  #[serde(default)]
  short: Option<String>,
  address: String,
  port: u16,
  http_port: Option<u16>,
  fingerprint: String,
}

impl HubInfo {
  fn certificate(&self) -> String {
    self.fingerprint.replace(':', "").to_ascii_lowercase()
  }
}

/// A code as typed: letters and digits only, upper case ("abc 123" is ABC123).
pub fn clean_code(code: &str) -> Result<String, String> {
  let code: String = code.chars().filter(|c| c.is_ascii_alphanumeric()).collect::<String>().to_ascii_uppercase();
  if code.len() < 4 || code.len() > 64 {
    return Err("BAD_CODE: that code is too short. It is the 6 characters shown under the QR code.".into());
  }
  Ok(code)
}

// "myhub", "myhub:48080" or an address, also out of a web address: the host, and the port he gave.
fn named(hint: &str) -> (String, Option<u16>) {
  let hint = hint.trim().trim_start_matches("http://").trim_start_matches("https://").split('/').next().unwrap_or("");
  let (host, port) = match hint.strip_prefix('[').and_then(|h| h.split_once(']')) {
    Some((host, rest)) => (host, rest.strip_prefix(':')),
    None => hint.split_once(':').filter(|(_, port)| !port.contains(':')).map_or((hint, None), |(host, port)| (host, Some(port))),
  };
  (host.trim().trim_end_matches('.').to_string(), port.and_then(|p| p.parse().ok()))
}

// The hub he named, and no other: one that answers sooner must never be given his code. The port he gave may be the setup
// page's or, as his browser shows it, the hub's own, so the usual setup ports are asked beside it.
fn places_named(host: &str, port: Option<u16>) -> Vec<(String, u16)> {
  let usual = setup_ports().iter().copied().filter(|p| Some(*p) != port);
  port.into_iter().chain(usual).map(|port| (host.to_string(), port)).collect()
}

// Where the hub may be when he named none, without repeats.
async fn places(known: Option<&HubConfig>) -> Vec<(String, u16)> {
  let mut hosts: Vec<String> = known.iter().flat_map(|k| [k.address.clone(), k.name.trim_end_matches('.').to_string()]).collect();
  #[cfg(desktop)]
  hosts.extend(tailscale().await.as_ref().map(tailnet_hosts).unwrap_or_default());
  let mut seen = std::collections::HashSet::new();
  hosts.retain(|host| !host.is_empty() && seen.insert(host.clone()));
  hosts.iter().flat_map(|host| places_named(host, None)).collect()
}

// The places of the hub he named, asked at this computer's own tailnet address too where the name is this computer's.
async fn places_of(host: &str, port: Option<u16>) -> Vec<(String, u16)> {
  hosts_named(host).await.iter().flat_map(|host| places_named(host, port)).collect()
}

async fn hosts_named(host: &str) -> Vec<String> {
  #[cfg(desktop)]
  if host.parse::<std::net::IpAddr>().is_err() {
    // The name itself is asked anyway, so a Tailscale that hangs may not hold it up for long.
    let status = tokio::time::timeout(Duration::from_secs(2), tailscale()).await.ok().flatten();
    return with_own(host, status.as_ref());
  }
  vec![host.to_string()]
}

// A computer may know its own name by its loopback address alone (Debian and Ubuntu: 127.0.1.1), where the hub does not
// answer. The name is this computer's as Tailscale has it, or as the system has it unless a peer goes by it: that one is meant then.
#[cfg(desktop)]
fn with_own(host: &str, status: Option<&serde_json::Value>) -> Vec<String> {
  let mut hosts = vec![host.to_string()];
  let Some((status, own)) = status.and_then(|s| Some((s, s.get("Self")?))) else { return hosts };
  let is = |of: &serde_json::Value, key: &str| {
    let name = of.get(key).and_then(|n| n.as_str()).unwrap_or("").trim_end_matches('.');
    !name.is_empty() && (name.eq_ignore_ascii_case(host) || name.split('.').next().is_some_and(|short| short.eq_ignore_ascii_case(host)))
  };
  let a_peers = || status.get("Peer").and_then(|p| p.as_object()).into_iter().flat_map(|p| p.values()).any(|p| is(p, "DNSName"));
  if is(own, "DNSName") || (is(own, "HostName") && !a_peers()) {
    hosts.extend(tailnet_address(own));
  }
  hosts
}

// What Tailscale's own CLI says of this computer and its tailnet; None if it is not there.
#[cfg(desktop)]
async fn tailscale() -> Option<serde_json::Value> {
  let candidates: &[&str] = if cfg!(target_os = "macos") {
    &["/Applications/Tailscale.app/Contents/MacOS/Tailscale", "/usr/local/bin/tailscale", "/opt/homebrew/bin/tailscale"]
  } else if cfg!(windows) {
    &["C:\\Program Files\\Tailscale\\tailscale.exe", "tailscale.exe"]
  } else {
    &["tailscale", "/usr/bin/tailscale", "/usr/local/bin/tailscale"]
  };
  for cli in candidates {
    let mut command = tokio::process::Command::new(cli);
    // The program inside Tailscale.app takes itself for the window app where no shell started it, and answers nothing.
    command.args(["status", "--json"]).env("TAILSCALE_BE_CLI", "1").kill_on_drop(true);
    #[cfg(windows)]
    command.creation_flags(0x0800_0000); // no console window
    #[cfg(target_os = "linux")]
    crate::outside::computers_own(command.as_std_mut());
    let Ok(Ok(out)) = tokio::time::timeout(Duration::from_secs(5), command.output()).await else { continue };
    let Ok(status) = serde_json::from_slice::<serde_json::Value>(&out.stdout) else { continue };
    return Some(status).filter(is_on);
  }
  None
}

// Off, it goes on naming this computer's address, which is not on this computer then.
#[cfg(desktop)]
fn is_on(status: &serde_json::Value) -> bool {
  status.get("BackendState").and_then(|s| s.as_str()) == Some("Running")
}

#[cfg(desktop)]
fn tailnet_address(of: &serde_json::Value) -> Option<String> {
  Some(of.get("TailscaleIPs")?.as_array()?.iter().filter_map(|v| v.as_str()).find(|ip| !ip.contains(':'))?.to_string())
}

// This computer and its online peers, by address. Tailscale lists it apart from them, and the hub may well be here.
#[cfg(desktop)]
fn tailnet_hosts(status: &serde_json::Value) -> Vec<String> {
  let peers = status.get("Peer").and_then(|p| p.as_object()).into_iter().flat_map(|p| p.values()).filter(|p| p.get("Online").and_then(|o| o.as_bool()) != Some(false));
  status.get("Self").into_iter().chain(peers).filter_map(tailnet_address).take(64).collect()
}

const NO_HUB: &str = "NOT_A_HUB: something answers at that address, but it is not a Vocorum hub. Check the address.";

// What one place answered.
enum Answer {
  Hub(HubInfo, u16),
  // It answers on the setup port but has no /vocorum-hub.json: a hub from before codes.
  Old,
  // Something else answers there: a router, another website.
  NoHub,
  Nothing,
}

async fn ask(client: &reqwest::Client, host: &str, port: u16) -> Answer {
  let host = if host.contains(':') { format!("[{host}]") } else { host.to_string() };
  let Ok(r) = client.get(format!("http://{host}:{port}/vocorum-hub.json")).send().await else { return Answer::Nothing };
  if r.status() == reqwest::StatusCode::NOT_FOUND {
    let ca = client.get(format!("http://{host}:{port}/vocorum-ca.crt")).send().await;
    return if ca.is_ok_and(|c| c.status().is_success()) { Answer::Old } else { Answer::NoHub };
  }
  if !r.status().is_success() {
    return Answer::NoHub;
  }
  match r.json::<HubInfo>().await {
    Ok(info) => Answer::Hub(info, port),
    Err(error) if error.is_timeout() => Answer::Nothing,
    Err(_) => Answer::NoHub,
  }
}

pub fn in_tailnet(ip: std::net::IpAddr) -> bool {
  match ip {
    std::net::IpAddr::V4(v4) => {
      let o = v4.octets();
      o[0] == 100 && (64..128).contains(&o[1])
    }
    std::net::IpAddr::V6(v6) => v6.segments()[..3] == [0xfd7a, 0x115c, 0xa1e0],
  }
}

// The address this device would send from towards `to` (no packet leaves: a UDP socket only picks its
// route), or None when there is no route at all.
fn route_from(to: &str) -> Option<std::net::IpAddr> {
  let bind = if to.starts_with('[') { "[::]:0" } else { "0.0.0.0:0" };
  let socket = std::net::UdpSocket::bind(bind).ok()?;
  socket.connect(to).ok()?;
  socket.local_addr().ok().map(|a| a.ip())
}

/// What this device would send from: towards the hub, into a tailnet, and to the internet by either kind of address. A new
/// one here is a network that came or changed, on every system and without a packet; over a tailnet the way to the hub
/// itself stays the same through all of that.
pub fn paths(hub: std::net::SocketAddr) -> [Option<std::net::IpAddr>; 4] {
  [route_from(&hub.to_string()), route_from("100.100.100.100:53"), route_from("1.1.1.1:53"), route_from("[2606:4700:4700::1111]:53")]
}

/// Whether this device has a way into a tailnet (Tailscale's own resolver is routed through it), and
/// whether it is on any network at all.
pub fn network() -> (bool, bool) {
  let tailnet = [route_from("100.100.100.100:53"), route_from("[fd7a:115c:a1e0::53]:53")].into_iter().flatten().any(in_tailnet);
  let online = tailnet || route_from("1.1.1.1:53").is_some_and(|ip| !ip.is_loopback()) || route_from("[2606:4700:4700::1111]:53").is_some();
  (tailnet, online)
}

fn client() -> Result<reqwest::Client, String> {
  reqwest::Client::builder()
    .no_proxy()
    .redirect(reqwest::redirect::Policy::none())
    .connect_timeout(Duration::from_secs(3))
    .timeout(Duration::from_secs(5))
    .build()
    .map_err(|e| e.to_string())
}

// A pairing link from what a hub said about itself; `expect` is a fingerprint he gave or this app pinned.
fn link_from(info: &HubInfo, port: u16, code: &str, expect: Option<&str>) -> Result<(PairLink, String), String> {
  let fingerprint = info.certificate();
  if let Some(expect) = expect {
    if expect.replace(':', "").to_ascii_lowercase() != fingerprint {
      return Err("CERT_MISMATCH: the hub that answered has a different certificate from the one expected, so pairing stopped.".into());
    }
  }
  let short = info.short.clone().filter(|s| !s.is_empty()).unwrap_or_else(|| info.name.split('.').next().unwrap_or(&info.name).to_string());
  let link = crate::hub::parse_link(&format!(
    "vocorum://pair?h={}&a={}&p={}&hp={}&fp={}&c={}",
    info.name, info.address, info.port, info.http_port.unwrap_or(port), fingerprint, code
  ))
  .map_err(|_| "HUB_UNREACHABLE: the hub that answered gave an address this app can't use.".to_string())?;
  Ok((link, short))
}

/// Finds the hub for a typed code. `hint` is the "Hub name" field when he filled it in.
pub async fn discover(code: &str, hint: Option<&str>, known: Option<&HubConfig>) -> Result<(PairLink, String), String> {
  let code = clean_code(code)?;
  let (tailnet, online) = network();
  if !online {
    return Err("NO_NETWORK: this device is not connected to a network.".into());
  }
  let (info, port) = match hint.map(named).filter(|(host, _)| !host.is_empty()) {
    Some((host, port)) => find(places_of(&host, port).await, Some(port), known, tailnet).await?,
    None => find(places(known).await, None, known, tailnet).await?,
  };
  let pinned = known.filter(|k| k.name == info.name.to_ascii_lowercase()).map(|k| k.ca_sha256.clone());
  link_from(&info, port, &code, pinned.as_deref())
}

// How long a second hub may take after the first has answered. This much is all that one hub alone waits longer.
const SECOND_HUB: Duration = Duration::from_millis(300);

// A code is good at one hub alone, so with several he says which. A line each: what to call it, a tab, where it answered.
fn which_hub(hubs: &[(HubInfo, String)]) -> String {
  let plain = |s: &str| s.chars().filter(|c| !c.is_control()).take(64).collect::<String>();
  let short = |i: &HubInfo| plain(i.short.as_deref().unwrap_or(i.name.split('.').next().unwrap_or(&i.name)));
  // The shortest that tells them apart: two hubs of one computer may well share their name.
  let ways: [Vec<String>; 3] = [
    hubs.iter().map(|(i, _)| short(i)).collect(),
    hubs.iter().map(|(i, _)| plain(&i.name)).collect(),
    hubs.iter().map(|(i, at)| format!("{} ({at})", short(i))).collect(),
  ];
  let apart = |names: &&Vec<String>| names.iter().all(|n| !n.is_empty()) && names.iter().collect::<std::collections::HashSet<_>>().len() == names.len();
  let names = ways.iter().find(apart).unwrap_or(&ways[2]);
  let mut lines: Vec<String> = names.iter().zip(hubs).map(|(name, (_, at))| format!("{name}\t{at}")).collect();
  // Not as they answered: the names must not change places under his finger from one try to the next.
  lines.sort();
  format!("WHICH_HUB: more than one hub answered, and the code went to none of them. Type the name of yours.\n{}", lines.join("\n"))
}

/// The one hub at these places, and the setup port it answered on. `named`: he named the hub, with this port if he gave one,
/// and these are its places alone.
async fn find(places: Vec<(String, u16)>, named: Option<Option<u16>>, known: Option<&HubConfig>, tailnet: bool) -> Result<(HubInfo, u16), String> {
  let client = client()?;
  let (typed, given) = (named.is_some(), named.flatten());
  let mut asks = tokio::task::JoinSet::new();
  for (host, port) in places {
    let client = client.clone();
    asks.spawn(async move { (ask(&client, &host, port).await, host) });
  }
  let mut deadline = tokio::time::Instant::now() + Duration::from_secs(8);
  let mut hubs: Vec<(HubInfo, u16, String)> = Vec::new();
  let (mut old, mut no_hub) = (false, false);
  while let Ok(Some(answer)) = tokio::time::timeout_at(deadline, asks.join_next()).await {
    let Ok((answer, host)) = answer else { continue };
    match answer {
      // One computer may run two hubs: that at a usual setup port is the one he named only when it is on the port he gave.
      Answer::Hub(info, port) if given.is_some_and(|given| port == given || info.port == given) => return Ok((info, port)),
      Answer::Hub(..) if given.is_some() => {}
      // One hub answers at each of its addresses and ports: its certificate says that it is the same.
      Answer::Hub(info, _) if hubs.iter().any(|(h, ..)| h.certificate() == info.certificate()) => {}
      Answer::Hub(info, port) => {
        if hubs.is_empty() {
          deadline = deadline.min(tokio::time::Instant::now() + SECOND_HUB);
        }
        let at = if host.contains(':') { format!("[{host}]:{port}") } else { format!("{host}:{port}") };
        hubs.push((info, port, at));
      }
      Answer::Old => old = true,
      // Only of the place he named: other devices on his network may well have a website.
      Answer::NoHub if typed => no_hub = true,
      _ => {}
    }
  }
  if hubs.len() > 1 {
    return Err(which_hub(&hubs.into_iter().map(|(info, _, at)| (info, at)).collect::<Vec<_>>()));
  }
  if let Some((info, port, _)) = hubs.pop() {
    return Ok((info, port));
  }
  if old {
    return Err("HUB_TOO_OLD: the hub answered but is too old for codes. Scan its QR code, or update the hub.".into());
  }
  Err(if no_hub {
    NO_HUB.into()
  } else if !tailnet && !typed {
    "NOT_ON_TAILNET: this device is not on a Tailscale network. Open Tailscale and sign in with the hub's account.".into()
  } else if typed || known.is_some() {
    "HUB_UNREACHABLE: the hub did not answer. Check the hub computer is on.".into()
  } else {
    "hub-not-found: no hub found. Enter the hub name shown under the code.".into()
  })
}

/// Advanced setup: every part given by hand (docs: pairing-no-terminal "Two paths"). `fingerprint`
/// None trusts the hub's certificate on first use; `code` may be a whole pairing link instead.
pub struct Manual {
  pub address: String,
  pub port: Option<u16>,
  pub http_port: Option<u16>,
  pub fingerprint: Option<String>,
  pub code: String,
}

pub async fn manual(m: &Manual) -> Result<(PairLink, String), String> {
  let code = clean_code(&m.code)?;
  let (_, online) = network();
  if !online {
    return Err("NO_NETWORK: this device is not connected to a network.".into());
  }
  let (host, beside) = named(&m.address);
  let port = m.port.or(beside);
  let (mut info, http) = match m.http_port {
    Some(http) => find(hosts_named(&host).await.into_iter().map(|host| (host, http)).collect(), Some(None), None, true).await?,
    None => find(places_of(&host, port).await, Some(port), None, true).await?,
  };
  // With the setup port given too, the other one can only be the hub's own.
  if let Some(port) = m.port.filter(|_| m.http_port.is_some()) {
    info.port = port;
  }
  link_from(&info, http, &code, m.fingerprint.as_deref().filter(|f| !f.trim().is_empty()))
}

/// The name this device gives itself: the computer's name on a desktop, "iPad" or "iPhone" on iOS.
pub async fn device_name(app: &tauri::AppHandle) -> Option<String> {
  #[cfg(target_os = "ios")]
  {
    // At most 2 s: pairing never waits on the name (the hub then keeps its own).
    tokio::time::timeout(Duration::from_secs(2), crate::photos::scan_text(app, "deviceName")).await.ok().and_then(|r| r.ok()).flatten()
  }
  #[cfg(not(target_os = "ios"))]
  {
    let _ = app;
    computer_name().filter(|n| !n.is_empty()).map(|n| n.chars().take(64).collect())
  }
}

#[cfg(not(target_os = "ios"))]
fn computer_name() -> Option<String> {
  #[cfg(target_os = "macos")]
  {
    let out = std::process::Command::new("scutil").args(["--get", "ComputerName"]).output().ok()?;
    return String::from_utf8(out.stdout).ok().map(|s| s.trim().to_string());
  }
  #[cfg(windows)]
  {
    return std::env::var("COMPUTERNAME").ok();
  }
  #[cfg(not(any(target_os = "macos", windows)))]
  {
    std::fs::read_to_string("/etc/hostname").ok().map(|s| s.trim().to_string())
  }
}

#[cfg(test)]
mod tests {
  use super::*;

  #[test]
  fn tailnet_addresses() {
    assert!(in_tailnet("100.101.2.3".parse().unwrap()));
    assert!(!in_tailnet("100.128.0.1".parse().unwrap()));
    assert!(!in_tailnet("192.168.0.2".parse().unwrap()));
    assert!(in_tailnet("fd7a:115c:a1e0::1".parse().unwrap()));
  }

  #[test]
  fn the_computer_itself_is_asked_beside_its_online_peers() {
    let status = serde_json::json!({
      "Self": { "TailscaleIPs": ["203.0.113.5", "2001:db8::5"] },
      "Peer": {
        "a": { "TailscaleIPs": ["2001:db8::6", "203.0.113.6"], "Online": true },
        "b": { "TailscaleIPs": ["203.0.113.7"], "Online": false },
        "c": { "TailscaleIPs": [], "Online": true }
      }
    });
    assert_eq!(tailnet_hosts(&status), ["203.0.113.5", "203.0.113.6"]);
    assert!(tailnet_hosts(&serde_json::json!({ "Self": { "TailscaleIPs": null }, "Peer": null })).is_empty());
  }

  #[test]
  fn a_tailscale_that_is_off_names_no_places() {
    assert!(is_on(&serde_json::json!({ "BackendState": "Running" })));
    for off in [serde_json::json!({ "BackendState": "Stopped", "Self": { "TailscaleIPs": ["203.0.113.5"] } }), serde_json::json!({})] {
      assert!(!is_on(&off));
    }
  }

  #[test]
  fn a_name_of_this_computer_is_asked_at_its_tailnet_address_too_and_no_other_name_is() {
    let status = serde_json::json!({
      "Self": { "HostName": "Garden-PC", "DNSName": "garden-pc-1.example.ts.net.", "TailscaleIPs": ["2001:db8::5", "203.0.113.5"] },
      "Peer": { "a": { "HostName": "Shed", "DNSName": "shed.example.ts.net.", "TailscaleIPs": ["203.0.113.6"], "Online": true } }
    });
    let asked = |host: &str, status| with_own(host, status).split_off(1);
    for own in ["garden-pc-1", "Garden-PC-1.example.ts.net", "garden-pc", "GARDEN-PC"] {
      assert_eq!(asked(own, Some(&status)), ["203.0.113.5"], "{own}");
    }
    for other in ["shed", "shed.example.ts.net", "garden", "garden-pc-1.example.com", "hub.example.com", ""] {
      assert!(asked(other, Some(&status)).is_empty(), "{other}");
    }
    assert!(asked("garden-pc", None).is_empty());
    // Two computers may call themselves the same: in the tailnet the name is only one's.
    let mut taken = status.clone();
    taken["Peer"]["b"] = serde_json::json!({ "HostName": "garden-pc", "DNSName": "garden-pc.example.ts.net.", "TailscaleIPs": ["203.0.113.7"], "Online": false });
    assert!(asked("garden-pc", Some(&taken)).is_empty());
    assert_eq!(asked("garden-pc-1", Some(&taken)), ["203.0.113.5"]);
  }

  #[tokio::test]
  async fn the_hub_on_this_computer_is_found_by_its_name_where_that_leads_elsewhere() {
    let (address, port) = site(hub("garden.example.com", 47443), Duration::ZERO).await;
    let status = serde_json::json!({ "Self": { "HostName": "garden.invalid", "DNSName": "", "TailscaleIPs": [address] } });
    let places = with_own("garden.invalid", Some(&status)).into_iter().map(|host| (host, port)).collect();
    assert_eq!(find(places, Some(None), None, true).await.unwrap().0.name, "garden.example.com");
  }

  #[test]
  fn codes_lose_spaces_and_case() {
    assert_eq!(clean_code("abc 123").unwrap(), "ABC123");
    assert_eq!(clean_code(" ab-c1 23 ").unwrap(), "ABC123");
    assert!(clean_code("ab").unwrap_err().starts_with("BAD_CODE"));
  }

  #[test]
  fn a_hub_is_asked_at_every_usual_setup_port_beside_the_port_he_gave() {
    assert_eq!(setup_ports(), [17080, 47080]);
    let asked = |hint: &str| {
      let (host, port) = named(hint);
      places_named(&host, port).into_iter().map(|(h, p)| format!("{h} {p}")).collect::<Vec<_>>().join(", ")
    };
    assert_eq!(asked("myhub"), "myhub 17080, myhub 47080");
    assert_eq!(asked("myhub:47999"), "myhub 47999, myhub 17080, myhub 47080");
    assert_eq!(asked("https://myhub:47443/"), "myhub 47443, myhub 17080, myhub 47080");
    assert_eq!(asked("https://myhub:17443/"), "myhub 17443, myhub 17080, myhub 47080");
    assert_eq!(asked("http://203.0.113.7:47080/?code=X"), "203.0.113.7 47080, 203.0.113.7 17080");
    assert_eq!(asked("2001:db8::1"), "2001:db8::1 17080, 2001:db8::1 47080");
    assert_eq!(asked("[2001:db8::1]:48443"), "2001:db8::1 48443, 2001:db8::1 17080, 2001:db8::1 47080");
  }

  #[tokio::test]
  async fn the_hub_this_app_knew_is_asked_at_every_usual_setup_port() {
    let known: HubConfig = serde_json::from_value(serde_json::json!({ "name": "old.example.com", "address": "203.0.113.7", "port": 47443, "caDer": "", "caSha256": "ab", "keyId": "k", "deviceId": "d", "deviceName": "this computer" })).unwrap();
    let asked = places(Some(&known)).await;
    for host in ["203.0.113.7", "old.example.com"] {
      for port in setup_ports() {
        assert_eq!(asked.iter().filter(|(h, p)| h == host && p == port).count(), 1);
      }
    }
  }

  #[tokio::test]
  async fn a_website_that_is_no_hub_is_told_from_an_address_where_nothing_answers() {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let site = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = site.local_addr().unwrap().port();
    let answers = tokio::spawn(async move {
      for (status, body) in [("200 OK", "<h1>Router</h1>"), ("302 Found", ""), ("404 Not Found", ""), ("404 Not Found", "")] {
        let (mut to, _) = site.accept().await.unwrap();
        let _ = to.read(&mut [0; 2048]).await;
        let _ = to.write_all(format!("HTTP/1.1 {status}\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
      }
    });
    let _ = rustls::crypto::ring::default_provider().install_default();
    let client = client().unwrap();
    for _ in 0..3 {
      assert!(matches!(ask(&client, "127.0.0.1", port).await, Answer::NoHub));
    }
    answers.await.unwrap();
    assert!(matches!(ask(&client, "127.0.0.1", port).await, Answer::Nothing));
  }

  // A place that answers every request with `body`, `after` a moment.
  async fn site(body: String, after: Duration) -> (String, u16) {
    use tokio::io::{AsyncReadExt, AsyncWriteExt};
    let _ = rustls::crypto::ring::default_provider().install_default();
    let site = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let port = site.local_addr().unwrap().port();
    tokio::spawn(async move {
      while let Ok((mut to, _)) = site.accept().await {
        let _ = to.read(&mut [0; 2048]).await;
        tokio::time::sleep(after).await;
        let _ = to.write_all(format!("HTTP/1.1 200 OK\r\nconnection: close\r\ncontent-length: {}\r\n\r\n{body}", body.len()).as_bytes()).await;
      }
    });
    ("127.0.0.1".into(), port)
  }

  #[tokio::test]
  async fn a_website_at_any_place_of_the_hub_he_named_is_said_to_be_no_hub() {
    let router = site("<h1>Router</h1>".into(), Duration::ZERO).await;
    // A port nobody listens on, as the first of the two that are asked.
    let nobody = ("127.0.0.1".to_string(), std::net::TcpListener::bind("127.0.0.1:0").unwrap().local_addr().unwrap().port());
    let said = |named| find(vec![nobody.clone(), router.clone()], named, None, true);
    assert!(said(Some(None)).await.err().unwrap().starts_with("NOT_A_HUB"));
    // One he did not name is some device of his, not his hub.
    assert!(said(None).await.err().unwrap().starts_with("hub-not-found"));
  }

  fn hub(name: &str, port: u16) -> String {
    hub_with(name, port, "ab")
  }

  fn hub_with(name: &str, port: u16, certificate: &str) -> String {
    serde_json::json!({ "name": name, "address": "127.0.0.1", "port": port, "httpPort": 47080, "fingerprint": certificate.repeat(32) }).to_string()
  }

  #[tokio::test]
  async fn with_two_hubs_and_no_name_the_code_goes_to_neither_and_he_is_asked() {
    let soon = SECOND_HUB / 3;
    // The one that answers later is still named first.
    let one = site(hub_with("one.example.com", 47443, "ab"), soon).await;
    let two = site(hub_with("two.example.com", 47443, "cd"), Duration::ZERO).await;
    let at = |(host, port): &(String, u16)| format!("{host}:{port}");
    let said = find(vec![one.clone(), two.clone()], None, None, true).await.err().unwrap();
    assert!(said.starts_with("WHICH_HUB: "));
    assert_eq!(said.lines().skip(1).collect::<Vec<_>>(), [format!("one\t{}", at(&one)), format!("two\t{}", at(&two))]);
    // The same of one computer he named, where both have its name. What he presses is a place, and leads to that hub alone.
    let twin = site(hub_with("one.example.com", 17443, "cd"), soon).await;
    let said = find(vec![one.clone(), twin.clone()], Some(None), None, true).await.err().unwrap();
    assert!(said.lines().any(|l| l == format!("one ({0})\t{0}", at(&twin))), "{said}");
    let (host, port) = named(&at(&twin));
    assert_eq!(find(vec![(host, port.unwrap()), one], Some(port), None, true).await.unwrap().0.port, 17443);
  }

  #[tokio::test]
  async fn one_hub_that_answers_at_two_places_is_one_hub_and_is_not_waited_for_long() {
    let first = site(hub_with("one.example.com", 47443, "ab"), Duration::ZERO).await;
    let again = site(hub_with("one.example.com", 47443, "AB"), Duration::ZERO).await;
    let silent = tokio::net::TcpListener::bind("127.0.0.1:0").await.unwrap();
    let slow = ("127.0.0.1".to_string(), silent.local_addr().unwrap().port());
    let start = std::time::Instant::now();
    assert_eq!(find(vec![first.clone(), again.clone()], None, None, true).await.unwrap().0.name, "one.example.com");
    // Every place has answered: nobody is left to wait for.
    assert!(start.elapsed() < SECOND_HUB, "{:?}", start.elapsed());
    let start = std::time::Instant::now();
    assert_eq!(find(vec![first, again, slow], None, None, true).await.unwrap().0.name, "one.example.com");
    assert!(start.elapsed() >= SECOND_HUB && start.elapsed() < Duration::from_secs(2), "{:?}", start.elapsed());
  }

  #[tokio::test]
  async fn of_two_hubs_on_one_computer_the_code_goes_to_the_one_on_the_port_he_gave() {
    let slow = Duration::from_millis(300);
    let (his, other) = (site(hub("his.example.com", 48443), slow).await, site(hub("other.example.com", 47443), Duration::ZERO).await);
    // As `places_named` puts them: the port he gave first.
    let found = |places: Vec<(String, u16)>| async { let given = places[0].1; find(places, Some(Some(given)), None, true).await.map(|(info, _)| info.name) };
    assert_eq!(found(vec![his.clone(), other.clone()]).await.unwrap(), "his.example.com");
    // The port his browser shows, where nothing answers a setup question: the hub at the usual place says that it is its own.
    let silent = |port| ("127.0.0.2".to_string(), port);
    assert_eq!(found(vec![silent(47443), other.clone()]).await.unwrap(), "other.example.com");
    assert!(found(vec![silent(48443), other]).await.unwrap_err().starts_with("HUB_UNREACHABLE"));
  }

  #[test]
  fn a_setup_address_is_a_pairing_link() {
    const FP: &str = "aa0f4d1e9b2c3d4e5f60718293a4b5c6d7e8f90112233445566778899aabbccd";
    let link = crate::hub::parse_link(&format!("http://100.64.0.5:47080/?code=ABC%20123&h=myhub.tail.ts.net&p=47443&fp={FP}")).unwrap();
    assert_eq!(link.address, "100.64.0.5");
    assert_eq!(link.http_port, 47080);
    assert_eq!(link.port, 47443);
    assert_eq!(link.code, "ABC123");
    assert_eq!(link.name, "myhub.tail.ts.net");
  }
}
