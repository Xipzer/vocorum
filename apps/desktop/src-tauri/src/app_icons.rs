// App icon choices, as Discord's (web/src/app-icons.json is the list, the first its default; the tiles are
// web/public/icons/<id>.svg, painted for the apps by apps/desktop/scripts/icons.mjs).
//
// The page asks app_icons() -> { current, choices, scope } and set_app_icon({ id }) -> { current }.
// `choices` are the ids this build carries, so a new icon reaches an app with its next build. The
// choice is kept on the device and not sent to the hub.
// - iPhone and iPad (scope "home"): the Home Screen icon, one of the alternate icons AppIcon-<id> (a set of pictures, or
//   for glass, which only they offer, a document iOS draws it from).
//   iOS tells the person each time that the icon changed.
// - Computers (scope "running"): the icon of the app's windows and its taskbar button, on a Mac its Dock
//   icon, while the app runs. The icon of the installed program (Finder) stays the default. On Windows
//   the app's own shortcuts (Start menu, desktop, a pinned taskbar button) show it too, also with the
//   app closed. The tray never does (badge.rs). Under Wayland a window has no icon of its own, so the
//   app does not list the feature there.
// Errors start with a word: UNKNOWN_ICON, NOT_SUPPORTED.

use serde_json::{json, Value};
use tauri::AppHandle;

use crate::app_icons_list::{IDS, RETIRED};

pub const FEATURE: &str = "app-icon";

pub fn supported() -> bool {
  #[cfg(target_os = "linux")]
  return std::env::var_os("WAYLAND_DISPLAY").is_none();
  #[cfg(not(target_os = "linux"))]
  true
}

// A choice that was taken out is read as its twin.
fn known(id: &str) -> Result<&'static str, String> {
  let id = RETIRED.chunks(2).find(|pair| pair[0] == id).map_or(id, |pair| pair[1]);
  IDS.iter().copied().find(|known| *known == id).ok_or_else(|| "UNKNOWN_ICON: this app was not built with that icon.".to_string())
}

#[cfg(desktop)]
mod imp {
  use super::*;
  #[cfg(not(target_os = "macos"))]
  use tauri::Manager;

  pub const SCOPE: &str = "running";

  fn file(app: &AppHandle) -> std::path::PathBuf {
    crate::homes::shell(app).dir.join("app-icon")
  }

  pub async fn current(app: &AppHandle) -> Result<&'static str, String> {
    Ok(kept(app))
  }

  #[cfg(target_os = "macos")]
  fn show(app: &AppHandle, id: &'static str) {
    use objc2::runtime::AnyObject;
    use objc2::{class, msg_send};
    let bytes = crate::app_icons_list::image(id);
    let _ = app.run_on_main_thread(move || unsafe {
      let shared: *mut AnyObject = msg_send![class!(NSApplication), sharedApplication];
      // nil puts the app's own icon back.
      let image: *mut AnyObject = match bytes {
        Some(bytes) => {
          let data: *mut AnyObject = msg_send![class!(NSData), dataWithBytes: bytes.as_ptr() as *const std::ffi::c_void, length: bytes.len()];
          let alloc: *mut AnyObject = msg_send![class!(NSImage), alloc];
          msg_send![alloc, initWithData: data]
        }
        None => std::ptr::null_mut(),
      };
      let _: () = msg_send![shared, setApplicationIconImage: image];
      if !image.is_null() {
        let _: () = msg_send![image, release];
      }
    });
  }

  #[cfg(target_os = "linux")]
  fn show(app: &AppHandle, id: &'static str) {
    let image = match crate::app_icons_list::image(id) {
      Some(bytes) => tauri::image::Image::from_bytes(bytes).ok(),
      None => app.default_window_icon().cloned(),
    };
    let Some(image) = image else { return };
    for window in app.webview_windows().values() {
      let _ = window.set_icon(image.clone());
    }
  }

  // A window on Windows has two icons: the small one (its title bar) and the big one (Alt+Tab, and the
  // taskbar button of an app without a shortcut). Tauri's set_icon sets only the small one
  // (tauri-apps/tauri#15269). Both are set here, each drawn at the size this screen asks for.
  #[cfg(windows)]
  fn show(app: &AppHandle, id: &'static str) {
    let Some(image) = picture(id) else { return };
    dress_shortcuts(app);
    let app = app.clone();
    let _ = app.clone().run_on_main_thread(move || {
      for (label, window) in app.webview_windows() {
        if let Ok(hwnd) = window.hwnd() {
          set_window_icons(&label, hwnd.0 as isize, &image);
        }
      }
    });
  }

  #[cfg(windows)]
  fn picture(id: &str) -> Option<image::DynamicImage> {
    image::load_from_memory(crate::app_icons_list::image(id).unwrap_or(include_bytes!("../icons/icon.png"))).ok()
  }

  fn kept(app: &AppHandle) -> &'static str {
    std::fs::read_to_string(file(app)).ok().and_then(|id| known(id.trim()).ok()).unwrap_or(IDS[0])
  }

  /// A Windows .ico of the picture, at each size a taskbar or a Start menu asks for.
  #[cfg(any(windows, test))]
  pub(super) fn ico(image: &image::DynamicImage) -> Option<Vec<u8>> {
    let pictures = [16u32, 20, 24, 32, 40, 48, 64, 96, 256].into_iter().map(|n| Some((n, sized(image, n)?))).collect::<Option<Vec<_>>>()?;
    let mut out = vec![0, 0, 1, 0, pictures.len() as u8, 0];
    let mut at = 6 + 16 * pictures.len();
    for (n, png) in &pictures {
      out.extend([*n as u8, *n as u8, 0, 0, 1, 0, 32, 0]); // 256 is written as 0
      out.extend((png.len() as u32).to_le_bytes());
      out.extend((at as u32).to_le_bytes());
      at += png.len();
    }
    pictures.iter().for_each(|(_, png)| out.extend(png));
    Some(out)
  }

  // Windows gives the taskbar button of an installed app the picture of the app's shortcut (the pinned one,
  // else the Start menu's) and passes over the window's own icon. So the choice is written into each shortcut
  // that starts this program. The file's name follows its picture: Windows keeps a picture by its path.
  #[cfg(windows)]
  fn dress_shortcuts(app: &AppHandle) {
    static ONE: std::sync::Mutex<()> = std::sync::Mutex::new(());
    let app = app.clone();
    std::thread::spawn(move || {
      use sha2::{Digest, Sha256};
      let _one = ONE.lock().unwrap_or_else(|e| e.into_inner());
      let id = kept(&app);
      let Some(bytes) = picture(id).and_then(|image| ico(&image)) else { return };
      let name = format!("taskbar-{id}-{}.ico", Sha256::digest(&bytes)[..4].iter().map(|b| format!("{b:02x}")).collect::<String>());
      let dir = crate::homes::shell(&app).dir.clone();
      let icon = dir.join(&name);
      if std::fs::read(&icon).ok().as_deref() != Some(&bytes[..]) && std::fs::write(&icon, &bytes).is_err() {
        return;
      }
      let Ok(exe) = std::env::current_exe() else { return };
      let places = match (crate::data_dir(), std::env::var_os("APPDATA").map(std::path::PathBuf::from)) {
        // A test profile runs beside the person's own app and leaves that app's shortcuts alone. It takes every step
        // here all the same, with a folder of its own: 0.2.100 ended at each start in a step only the real app took.
        (Some(profile), _) => vec![profile.join("shortcuts")],
        (None, Some(roaming)) => {
          let mut places = vec![roaming.join("Microsoft/Windows/Start Menu/Programs"), roaming.join("Microsoft/Internet Explorer/Quick Launch/User Pinned/TaskBar")];
          places.extend(app.path().desktop_dir().ok());
          places
        }
        (None, None) => return,
      };
      if let Err(error) = shortcuts::set_icon(&places, &exe, &icon) {
        eprintln!("[vocorum] a shortcut kept its icon: {error}");
        return;
      }
      for old in std::fs::read_dir(&dir).into_iter().flatten().flatten() {
        let file = old.file_name().to_string_lossy().into_owned();
        if file.starts_with("taskbar-") && file.ends_with(".ico") && file != name {
          let _ = std::fs::remove_file(old.path());
        }
      }
    });
  }

  #[cfg(windows)]
  pub(super) mod shortcuts {
    use std::path::{Path, PathBuf};
    use windows::core::{Interface, HSTRING, PCWSTR};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, CoUninitialize, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READWRITE};
    use windows::Win32::UI::Shell::{IShellLinkW, SHChangeNotify, ShellLink, SHCNE_ASSOCCHANGED, SHCNE_UPDATEITEM, SHCNF_FLUSH, SHCNF_IDLIST, SHCNF_PATHW, SLGP_RAWPATH};

    fn text(buffer: &[u16]) -> String {
      String::from_utf16_lossy(&buffer[..buffer.iter().position(|c| *c == 0).unwrap_or(buffer.len())])
    }

    fn open(link: &Path) -> windows::core::Result<(IShellLinkW, IPersistFile)> {
      unsafe {
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER)?;
        let file: IPersistFile = shell.cast()?;
        file.Load(&HSTRING::from(link), STGM_READWRITE)?;
        Ok((shell, file))
      }
    }

    fn target(shell: &IShellLinkW) -> String {
      let mut buffer = [0u16; 1024];
      let _ = unsafe { shell.GetPath(&mut buffer, std::ptr::null_mut(), SLGP_RAWPATH.0 as u32) };
      text(&buffer)
    }

    pub fn icon(shell: &IShellLinkW) -> String {
      let (mut buffer, mut index) = ([0u16; 1024], 0);
      let _ = unsafe { shell.GetIconLocation(&mut buffer, &mut index) };
      text(&buffer)
    }

    /// Every shortcut in these folders that starts `exe` shows `icon`; Windows hears of those that changed.
    pub fn set_icon(places: &[PathBuf], exe: &Path, icon_file: &Path) -> windows::core::Result<usize> {
      let started = unsafe { CoInitializeEx(None, COINIT_APARTMENTTHREADED) }.is_ok();
      let done = each(places, exe, icon_file);
      if started {
        unsafe { CoUninitialize() };
      }
      done
    }

    fn each(places: &[PathBuf], exe: &Path, icon_file: &Path) -> windows::core::Result<usize> {
      let (exe, wanted) = (exe.to_string_lossy().to_lowercase(), icon_file.to_string_lossy().into_owned());
      let (mut changed, mut failed) = (0, None);
      for link in places.iter().filter_map(|p| std::fs::read_dir(p).ok()).flatten().flatten().map(|e| e.path()) {
        if !link.extension().is_some_and(|e| e.eq_ignore_ascii_case("lnk")) {
          continue;
        }
        let Ok((shell, file)) = open(&link) else { continue };
        if target(&shell).to_lowercase() != exe || icon(&shell) == wanted {
          continue;
        }
        let path = HSTRING::from(link.as_path());
        let saved = unsafe { shell.SetIconLocation(&HSTRING::from(wanted.as_str()), 0).and_then(|()| file.Save(PCWSTR(path.as_ptr()), true)) };
        match saved {
          Ok(()) => {
            changed += 1;
            unsafe { SHChangeNotify(SHCNE_UPDATEITEM, SHCNF_PATHW | SHCNF_FLUSH, Some(path.as_ptr().cast()), None) };
          }
          Err(error) => failed = Some(error),
        }
      }
      if changed > 0 {
        unsafe { SHChangeNotify(SHCNE_ASSOCCHANGED, SHCNF_IDLIST | SHCNF_FLUSH, None, None) };
      }
      failed.map_or(Ok(changed), Err)
    }
  }

  #[cfg(windows)]
  fn set_window_icons(label: &str, hwnd: isize, image: &image::DynamicImage) {
    use std::collections::HashMap;
    use std::sync::Mutex;
    use windows::Win32::Foundation::{HWND, LPARAM, WPARAM};
    use windows::Win32::UI::HiDpi::{GetDpiForWindow, GetSystemMetricsForDpi};
    use windows::Win32::UI::WindowsAndMessaging::{
      CreateIconFromResourceEx, DestroyIcon, SendMessageW, HICON, ICON_BIG, ICON_SMALL, LR_DEFAULTCOLOR, SM_CXICON, SM_CXSMICON, WM_SETICON,
    };
    // The window does not own the icons it is given: the last pair of each window is let go once replaced.
    static SHOWN: Mutex<Option<HashMap<String, Vec<isize>>>> = Mutex::new(None);
    let window = HWND(hwnd as *mut _);
    let mut now = Vec::new();
    for (slot, metric) in [(ICON_SMALL, SM_CXSMICON), (ICON_BIG, SM_CXICON)] {
      let size = unsafe { GetSystemMetricsForDpi(metric, GetDpiForWindow(window).max(96)) }.max(16);
      let Some(png) = sized(image, size as u32) else { continue };
      let Ok(icon) = (unsafe { CreateIconFromResourceEx(&png, true, 0x0003_0000, size, size, LR_DEFAULTCOLOR) }) else { continue };
      unsafe { SendMessageW(window, WM_SETICON, Some(WPARAM(slot as usize)), Some(LPARAM(icon.0 as isize))) };
      now.push(icon.0 as isize);
    }
    if now.len() < 2 {
      return;
    }
    let before = SHOWN.lock().unwrap_or_else(|e| e.into_inner()).get_or_insert_with(HashMap::new).insert(label.to_owned(), now);
    for icon in before.into_iter().flatten() {
      let _ = unsafe { DestroyIcon(HICON(icon as *mut _)) };
    }
  }

  /// The picture at exactly this many pixels, as a PNG (what Windows takes for an icon).
  #[cfg(any(windows, test))]
  pub(super) fn sized(image: &image::DynamicImage, size: u32) -> Option<Vec<u8>> {
    let mut png = std::io::Cursor::new(Vec::new());
    image.resize_exact(size, size, image::imageops::FilterType::Lanczos3).into_rgba8().write_to(&mut png, image::ImageFormat::Png).ok()?;
    Some(png.into_inner())
  }

  pub async fn set(app: &AppHandle, id: &'static str) -> Result<(), String> {
    if id == IDS[0] {
      let _ = std::fs::remove_file(file(app));
    } else {
      std::fs::write(file(app), id).map_err(|e| e.to_string())?;
    }
    show(app, id);
    Ok(())
  }

  /// At start, after a window is made, and on Windows when it moves to a screen of another sharpness: the
  /// kept choice is shown again. Windows needs the default too, as nothing else fills the taskbar's icon.
  pub fn restore(app: &AppHandle) {
    if !supported() {
      return;
    }
    let id = kept(app);
    if id != IDS[0] || cfg!(windows) {
      show(app, id);
    }
  }
}

#[cfg(target_os = "ios")]
mod imp {
  use super::*;

  pub const SCOPE: &str = "home";
  const PREFIX: &str = "AppIcon-";

  pub async fn current(app: &AppHandle) -> Result<&'static str, String> {
    // "" is the default icon; no answer at all where iOS lets no app change its icon.
    let name = crate::photos::plugin_text(app, "appIcon", json!({})).await?.ok_or("NOT_SUPPORTED: this device can't change the app's icon.")?;
    Ok(name.strip_prefix(PREFIX).and_then(|id| known(id).ok()).unwrap_or(IDS[0]))
  }

  pub async fn set(app: &AppHandle, id: &'static str) -> Result<(), String> {
    let name = (id != IDS[0]).then(|| format!("{PREFIX}{id}"));
    crate::photos::plugin_text(app, "setAppIcon", json!({ "name": name })).await.map(drop)
  }
}

#[cfg(not(any(desktop, target_os = "ios")))]
mod imp {
  use super::*;
  pub const SCOPE: &str = "home";
  pub async fn current(_: &AppHandle) -> Result<&'static str, String> {
    Err("NOT_SUPPORTED: this app can't change its icon.".into())
  }
  pub async fn set(_: &AppHandle, _: &'static str) -> Result<(), String> {
    Err("NOT_SUPPORTED: this app can't change its icon.".into())
  }
}

#[cfg(desktop)]
pub use imp::restore;

#[tauri::command]
pub async fn app_icons(app: AppHandle) -> Result<Value, String> {
  if !supported() {
    return Err("NOT_SUPPORTED: windows have no icon of their own on this desktop.".into());
  }
  Ok(json!({ "current": imp::current(&app).await?, "choices": IDS, "scope": imp::SCOPE }))
}

#[tauri::command]
pub async fn set_app_icon(app: AppHandle, id: String) -> Result<Value, String> {
  if !supported() {
    return Err("NOT_SUPPORTED: windows have no icon of their own on this desktop.".into());
  }
  let id = known(&id)?;
  imp::set(&app, id).await?;
  Ok(json!({ "current": imp::current(&app).await? }))
}

#[cfg(all(test, desktop, not(target_os = "macos")))]
mod tests {
  use super::*;

  // Every choice, the default too, at the sizes Windows asks for at 100, 125, 150, 200 and 300 percent.
  #[test]
  fn each_choice_is_drawn_at_the_size_the_screen_asks_for() {
    for id in IDS {
      let bytes = crate::app_icons_list::image(id).unwrap_or(include_bytes!("../icons/icon.png"));
      let image = image::load_from_memory(bytes).expect(id);
      for size in [16, 20, 24, 32, 40, 48, 64, 96] {
        let icon = image::load_from_memory(&imp::sized(&image, size).expect(id)).expect(id).into_rgba8();
        assert_eq!(icon.dimensions(), (size, size), "{id}");
        assert!(icon.get_pixel(0, 0)[3] < 16, "{id} at {size}: clear corner");
        // The mark or its ground: a good part of the picture is solid.
        let solid = icon.pixels().filter(|p| p[3] > 240).count() as u32;
        assert!(solid * 10 > size * size, "{id} at {size}: {solid} solid pixels");
      }
    }
  }

  #[test]
  fn a_shortcuts_icon_holds_the_choice_at_every_size() {
    let image = image::load_from_memory(include_bytes!("../icons/icon.png")).unwrap();
    let bytes = imp::ico(&image).unwrap();
    assert_eq!(bytes[..6], [0, 0, 1, 0, 9, 0]);
    let read = image::load_from_memory_with_format(&bytes, image::ImageFormat::Ico);
    // The reader may be left out of this build; the entries are checked by hand either way.
    assert!(read.is_err() || read.unwrap().width() == 256);
    for entry in bytes[6..6 + 16 * 9].chunks(16) {
      let (len, at) = (u32::from_le_bytes(entry[8..12].try_into().unwrap()) as usize, u32::from_le_bytes(entry[12..].try_into().unwrap()) as usize);
      let picture = image::load_from_memory(&bytes[at..at + len]).unwrap();
      assert_eq!(picture.width() as u8, entry[0]);
    }
  }

  // A shortcut of this program takes the icon and keeps what else it says; another program's is left alone.
  #[cfg(windows)]
  #[test]
  fn only_this_programs_shortcuts_take_the_icon() {
    use windows::core::{Interface, HSTRING};
    use windows::Win32::System::Com::{CoCreateInstance, CoInitializeEx, IPersistFile, CLSCTX_INPROC_SERVER, COINIT_APARTMENTTHREADED, STGM_READ};
    use windows::Win32::UI::Shell::{IShellLinkW, ShellLink};
    let dir = std::env::temp_dir().join(format!("vocorum-links-{}", std::process::id()));
    std::fs::create_dir_all(&dir).unwrap();
    let (ours, theirs, icon) = (std::env::current_exe().unwrap(), std::path::PathBuf::from(r"C:\Windows\notepad.exe"), dir.join("a.ico"));
    let icon_of = |name: &str| unsafe {
      let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
      shell.cast::<IPersistFile>().unwrap().Load(&HSTRING::from(dir.join(name).as_path()), STGM_READ).unwrap();
      imp::shortcuts::icon(&shell)
    };
    unsafe {
      let _ = CoInitializeEx(None, COINIT_APARTMENTTHREADED);
      for (name, exe) in [("ours.lnk", &ours), ("theirs.lnk", &theirs)] {
        let shell: IShellLinkW = CoCreateInstance(&ShellLink, None, CLSCTX_INPROC_SERVER).unwrap();
        shell.SetPath(&HSTRING::from(exe.as_path())).unwrap();
        shell.cast::<IPersistFile>().unwrap().Save(&HSTRING::from(dir.join(name).as_path()), true).unwrap();
      }
    }
    assert_eq!(imp::shortcuts::set_icon(&[dir.clone()], &ours, &icon).unwrap(), 1);
    assert_eq!(icon_of("ours.lnk"), icon.to_string_lossy());
    assert_eq!(icon_of("theirs.lnk"), "");
    assert_eq!(imp::shortcuts::set_icon(&[dir.clone()], &ours, &icon).unwrap(), 0);
    let _ = std::fs::remove_dir_all(dir);
  }
}
