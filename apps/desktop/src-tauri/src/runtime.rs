//! Windows draws the app's page with WebView2. Windows 10 and 11 bring it, and the installer fetches it where it is
//! missing, but it can be removed later, and without it no window can open. Then the app says so in a window of
//! Windows' own, instead of ending without a word.

use windows::Win32::UI::Shell::ShellExecuteW;
use windows::Win32::UI::WindowsAndMessaging::{IDOK, MB_ICONWARNING, MB_OKCANCEL, MB_SETFOREGROUND, MessageBoxW, SW_SHOWNORMAL};
use windows::core::w;

/// True where the app can go on.
pub fn there() -> bool {
  if tauri::webview_version().is_ok() {
    return true;
  }
  let text = w!(
    "Vocorum needs Microsoft Edge WebView2 to show its window. It is a free part of Windows, and it is missing on this computer.\n\nPress OK to download it from Microsoft. Install it, then open Vocorum again."
  );
  unsafe {
    if MessageBoxW(None, text, w!("Vocorum"), MB_OKCANCEL | MB_ICONWARNING | MB_SETFOREGROUND) == IDOK {
      // Microsoft's lasting link to its small installer, the one Tauri's own installer uses.
      ShellExecuteW(None, w!("open"), w!("https://go.microsoft.com/fwlink/p/?LinkId=2124703"), None, None, SW_SHOWNORMAL);
    }
  }
  false
}
