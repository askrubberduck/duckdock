fn main() {
    // About's build: HEAD's short hash, read on every build (a path that never exists reruns this script).
    let hash = std::process::Command::new("git")
        .args(["rev-parse", "--short", "HEAD"])
        .output()
        .ok()
        .filter(|o| o.status.success())
        .map(|o| String::from_utf8_lossy(&o.stdout).trim().to_string())
        .unwrap_or_default();
    println!("cargo:rustc-env=DD_COMMIT={hash}");
    println!("cargo:rerun-if-changed=.rerun-always");
    tauri_build::build()
}
