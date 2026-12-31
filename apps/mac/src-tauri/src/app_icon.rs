//! The Dock and app switcher icon while the app runs. The page names one of the
//! built-in drawings and an accent; it never supplies an image, path or color.
//! Finder keeps the icon in the bundle, which is never written to: changing it
//! would break the signature that updates verify.

use objc2::{AnyThread, MainThreadMarker};
use objc2_app_kit::{NSApplication, NSImage};
use objc2_foundation::NSData;
use serde::Deserialize;

const CHECK: &str = include_str!("../../../../packages/ui/src/app-icons/check.svg");
const STACK: &str = include_str!("../../../../packages/ui/src/app-icons/stack.svg");
/// The color in both drawings that follows the accent.
const DRAWN: &str = "#c6a0f6";

#[derive(Clone, Copy, Debug, Deserialize)]
#[serde(rename_all = "lowercase")]
pub enum AppIcon {
    Check,
    Stack,
}

/// The dark-theme accents from `packages/ui/src/tokens/shipped.ts`: the icon's
/// background is dark in both themes.
const ACCENTS: [(&str, &str); 14] = [
    ("rosewater", "#f4dbd6"),
    ("flamingo", "#f0c6c6"),
    ("pink", "#f5bde6"),
    ("mauve", DRAWN),
    ("red", "#ed8796"),
    ("maroon", "#ee99a0"),
    ("peach", "#f5a97f"),
    ("yellow", "#eed49f"),
    ("green", "#a6da95"),
    ("teal", "#8bd5ca"),
    ("sky", "#91d7e3"),
    ("sapphire", "#7dc4e4"),
    ("blue", "#8aadf4"),
    ("lavender", "#b7bdf8"),
];

fn drawing(icon: AppIcon, accent: &str) -> Option<String> {
    let (_, hue) = ACCENTS.iter().find(|(name, _)| *name == accent)?;
    let art = match icon {
        AppIcon::Check => CHECK,
        AppIcon::Stack => STACK,
    };
    Some(art.replace(DRAWN, hue))
}

fn image(svg: &str) -> Option<objc2::rc::Retained<NSImage>> {
    NSImage::initWithData(NSImage::alloc(), &NSData::with_bytes(svg.as_bytes()))
        .filter(|image| image.isValid())
}

// Not async: Tauri runs it on the main thread, which AppKit requires.
#[tauri::command]
pub fn set_app_icon(
    window: tauri::WebviewWindow,
    icon: AppIcon,
    accent: String,
) -> Result<(), &'static str> {
    if window.label() != "main" {
        return Err("not-main-window");
    }
    let svg = drawing(icon, &accent).ok_or("invalid-app-icon")?;
    let main = MainThreadMarker::new().ok_or("app-icon-unavailable")?;
    let image = image(&svg).ok_or("app-icon-unavailable")?;
    // SAFETY: called on the main thread with a valid image, which AppKit retains.
    unsafe { NSApplication::sharedApplication(main).setApplicationIconImage(Some(&image)) };
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn colors_match_the_dark_theme() {
        let tokens = include_str!("../../../../packages/ui/src/tokens/shipped.ts");
        let dark = tokens.split_once("  dark: {").unwrap().1;
        let dark = dark.split_once('}').unwrap().0;
        let shipped: Vec<_> = dark
            .lines()
            .filter_map(|line| line.trim().trim_end_matches(',').split_once(": "))
            .map(|(name, hue)| (name, hue.trim_matches('\'')))
            .collect();
        assert_eq!(shipped, ACCENTS);
    }

    #[test]
    fn every_choice_draws_and_only_the_accent_changes() {
        for (icon, art) in [(AppIcon::Check, CHECK), (AppIcon::Stack, STACK)] {
            assert!(art.contains(DRAWN));
            for (accent, hue) in ACCENTS {
                let svg = drawing(icon, accent).unwrap();
                assert_eq!(svg.replace(hue, DRAWN), art);
                let size = image(&svg).unwrap().size();
                assert_eq!((size.width, size.height), (1024.0, 1024.0));
            }
        }
    }

    #[test]
    fn accepts_only_built_in_names() {
        for bad in ["", "Mauve", "#ffffff", "../icon.png"] {
            assert!(drawing(AppIcon::Check, bad).is_none());
        }
        for bad in ["\"Check\"", "\"finder\"", "\"/tmp/icon.png\"", "null"] {
            assert!(serde_json::from_str::<AppIcon>(bad).is_err());
        }
    }
}
