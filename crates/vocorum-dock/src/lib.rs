//! Dock, the device side: end-to-end encrypted direct messages between two Vocorum hubs.
//! No network and no Tauri here. The protocol is `dock-protocol.md`; only proven parts are used.

pub mod sas;
pub mod group;
pub mod store;
