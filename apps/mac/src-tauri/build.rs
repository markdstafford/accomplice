fn main() {
    let permissions = tauri_build::AppManifest::new().commands(&[
        "connection_info",
        "start_service",
        "installed_health",
        "replacement_display",
        "show_in_applications",
        "background_status",
        "remove_background_service",
        "setup_background_service",
        "open_login_items",
        "copy_start_command",
        "open_slack_setup",
        "open_source",
        "open_source_place",
        "open_markdown_link",
        "update_shortcut_hints",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(permissions))
        .expect("failed to build Accomplice capabilities");
}
