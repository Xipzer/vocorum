// The photo library of an iPhone or iPad, for the attach sheet: the Swift side (ios/Sources) asks
// PhotoKit, and the app's commands (src/photos.rs) call it through `Photos::call`.

use serde::{de::DeserializeOwned, Serialize};
use tauri::plugin::mobile::PluginInvokeError;
use tauri::plugin::{Builder, PluginHandle, TauriPlugin};
use tauri::{Manager, Runtime};

#[cfg(target_os = "ios")]
tauri::ios_plugin_binding!(init_plugin_vocorum_photos);

pub struct Photos<R: Runtime>(PluginHandle<R>);

impl<R: Runtime> Photos<R> {
  /// Runs one of the Swift plugin's methods. The error is the text Swift rejected with.
  pub async fn call<T: DeserializeOwned>(&self, command: &str, payload: impl Serialize) -> Result<T, String> {
    self.0.run_mobile_plugin_async(command, payload).await.map_err(|e| match e {
      PluginInvokeError::InvokeRejected(r) => r.message.unwrap_or_else(|| "The photo library did not answer.".into()),
      other => other.to_string(),
    })
  }
}

pub fn init<R: Runtime>() -> TauriPlugin<R> {
  Builder::new("vocorum-photos")
    .setup(|app, api| {
      #[cfg(target_os = "ios")]
      app.manage(Photos(api.register_ios_plugin(init_plugin_vocorum_photos)?));
      let _ = (app, api);
      Ok(())
    })
    .build()
}
