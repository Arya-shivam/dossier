fn main() {
    println!("cargo:rerun-if-changed=resources/sidecar/manifest.json");
    tauri_build::build()
}
