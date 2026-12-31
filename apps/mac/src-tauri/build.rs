fn main() {
    println!("cargo:rerun-if-env-changed=ACCOMPLICE_TRIAL_TRUST");
    println!("cargo:rerun-if-changed=../../../tools/mac/release-trust.json");
    let trust = match std::env::var_os("ACCOMPLICE_TRIAL_TRUST") {
        Some(path) => {
            let is = |name, expected| std::env::var(name).as_deref() == Ok(expected);
            assert!(
                is("GITHUB_ACTIONS", "true")
                    && is("RUNNER_ENVIRONMENT", "github-hosted")
                    && is("GITHUB_ACTOR", "markdstafford")
                    && is("AUTHORIZED_DISPOSABLE_TRUST", "true")
                    && is("GITHUB_WORKFLOW_REF",
                        "markdstafford/accomplice/.github/workflows/rehearse-mac-update.yml@refs/heads/main"),
                "Disposable trust requires the authorized hosted rehearsal"
            );
            println!("cargo:rerun-if-changed={}", path.to_string_lossy());
            std::path::PathBuf::from(path)
        }
        None => std::path::PathBuf::from("../../../tools/mac/release-trust.json"),
    };
    std::fs::copy(
        trust,
        std::path::PathBuf::from(std::env::var_os("OUT_DIR").unwrap()).join("release-trust.json"),
    )
    .expect("read reviewed release trust");

    let permissions = tauri_build::AppManifest::new().commands(&[
        "connection_info",
        "start_service",
        "installed_health",
        "replacement_display",
        "release_update",
        "cancel_update",
        "resume_update",
        "open_release_changelog",
        "show_in_applications",
        "background_status",
        "remove_background_service",
        "setup_background_service",
        "open_login_items",
        "open_slack_setup",
        "open_source",
        "open_source_place",
        "open_markdown_link",
        "update_shortcut_hints",
        "set_app_icon",
    ]);
    tauri_build::try_build(tauri_build::Attributes::new().app_manifest(permissions))
        .expect("failed to build Accomplice capabilities");
}
