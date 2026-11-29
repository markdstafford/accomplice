use std::sync::Arc;

use block2::RcBlock;
use objc2::{rc::Retained, runtime::ProtocolObject};
use objc2_app_kit::{
    NSWorkspace, NSWorkspaceDidWakeNotification, NSWorkspaceWillSleepNotification,
};
use objc2_foundation::{NSNotificationCenter, NSObjectProtocol, NSOperationQueue};
use serde::Serialize;
use tauri::{AppHandle, Emitter, EventTarget};

#[derive(Clone, Copy, Debug, PartialEq, Eq, Serialize)]
#[serde(rename_all = "kebab-case")]
enum PowerEvent {
    WillSleep,
    DidWake,
}

pub struct PowerObservers {
    center: Retained<NSNotificationCenter>,
    tokens: [Retained<ProtocolObject<dyn NSObjectProtocol>>; 2],
}

impl PowerObservers {
    fn new(
        center: Retained<NSNotificationCenter>,
        queue: Option<&NSOperationQueue>,
        receive: impl Fn(PowerEvent) + Send + Sync + 'static,
    ) -> Self {
        let receive = Arc::new(receive);
        // SAFETY: both names are AppKit notification constants. The blocks
        // capture only Send + Sync state, ignore the sender, and the center
        // retains its copies until we unregister the observer tokens.
        let tokens = unsafe {
            [
                (NSWorkspaceWillSleepNotification, PowerEvent::WillSleep),
                (NSWorkspaceDidWakeNotification, PowerEvent::DidWake),
            ]
            .map(|(name, event)| {
                let receive = receive.clone();
                let callback = RcBlock::new(move |_| receive(event));
                center.addObserverForName_object_queue_usingBlock(
                    Some(name),
                    None,
                    queue,
                    &callback,
                )
            })
        };
        Self { center, tokens }
    }
}

impl Drop for PowerObservers {
    fn drop(&mut self) {
        for token in &self.tokens {
            // SAFETY: each token was registered with this same center.
            unsafe { self.center.removeObserver(token.as_ref()) };
        }
    }
}

pub fn observe_workspace(app: AppHandle) -> PowerObservers {
    PowerObservers::new(
        NSWorkspace::sharedWorkspace().notificationCenter(),
        Some(&NSOperationQueue::mainQueue()),
        move |event| {
            let _ = app.emit_to(EventTarget::webview_window("main"), "service-power", event);
        },
    )
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::Mutex;

    #[test]
    fn forwards_sleep_and_wake_until_unregistered() {
        let center = NSNotificationCenter::new();
        let events = Arc::new(Mutex::new(Vec::new()));
        let captured = events.clone();
        let observer = PowerObservers::new(center.clone(), None, move |event| {
            captured.lock().unwrap().push(event);
        });
        // SAFETY: these are AppKit's notification names, with no sender and
        // no system side effects because this center is local to the test.
        unsafe {
            center.postNotificationName_object(NSWorkspaceWillSleepNotification, None);
            center.postNotificationName_object(NSWorkspaceDidWakeNotification, None);
            drop(observer);
            center.postNotificationName_object(NSWorkspaceWillSleepNotification, None);
        }
        assert_eq!(
            *events.lock().unwrap(),
            [PowerEvent::WillSleep, PowerEvent::DidWake]
        );
    }
}
