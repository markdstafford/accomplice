fn main() {
    let permissions = tauri_build::AppManifest::new().commands(&[
        "connection_info",
        "start_service",
        "open_slack_setup",
        "update_shortcut_hints",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(permissions))
        .expect("failed to build Accomplice capabilities");
}
