// A static libcrypto on Windows (SQLCipher's crypto, dock-openssl-windows.md) needs these system libraries.
fn main() {
    if std::env::var("CARGO_CFG_TARGET_OS").as_deref() == Ok("windows") {
        for lib in ["ws2_32", "crypt32", "advapi32", "user32", "gdi32"] {
            println!("cargo:rustc-link-lib=dylib={lib}");
        }
    }
}
