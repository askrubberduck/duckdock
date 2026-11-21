// Desktop notifications through UNUserNotificationCenter. A click comes to the delegate as an event: no thread or
// timer per notification (tauri-plugin-notification's macOS path kept one of each until the human cleared it, and
// polled usernoted twice a second for each). The chat a click opens rides in the request's identifier, so a click on a
// notification from before a restart opens its chat too (macOS launches the app for it).
use std::sync::atomic::{AtomicBool, AtomicU64, Ordering};
use std::sync::{Mutex, OnceLock};

use block2::{DynBlock, RcBlock};
use objc2::rc::Retained;
use objc2::runtime::{Bool, NSObject, NSObjectProtocol, ProtocolObject};
use objc2::{define_class, msg_send, AllocAnyThread};
use objc2_foundation::{NSError, NSString};
use objc2_user_notifications::{
    UNAuthorizationOptions, UNMutableNotificationContent, UNNotification, UNNotificationPresentationOptions,
    UNNotificationRequest, UNNotificationResponse, UNNotificationSound, UNUserNotificationCenter,
    UNUserNotificationCenterDelegate,
};
use tauri::{AppHandle, Manager, Webview};

static APP: OnceLock<AppHandle> = OnceLock::new();
// The page has loaded: a click's chat goes to it at once, else waits in PENDING for on_page_load (a launch by a click).
static LOADED: AtomicBool = AtomicBool::new(false);
static PENDING: Mutex<Option<String>> = Mutex::new(None);
static SEQ: AtomicU64 = AtomicU64::new(0);

define_class!(
    #[unsafe(super(NSObject))]
    #[name = "DuckdockNotes"]
    struct Notes;

    unsafe impl NSObjectProtocol for Notes {}

    unsafe impl UNUserNotificationCenterDelegate for Notes {
        #[unsafe(method(userNotificationCenter:didReceiveNotificationResponse:withCompletionHandler:))]
        fn did_receive(&self, _c: &UNUserNotificationCenter, r: &UNNotificationResponse, done: &DynBlock<dyn Fn()>) {
            let id = r.notification().request().identifier().to_string();
            open(id.split_once(' ').map(|(_, k)| k.to_string()).unwrap_or_default());
            done.call(());
        }

        // The window in front: nothing shown, as before (the page notifies only what the human is not looking at).
        #[unsafe(method(userNotificationCenter:willPresentNotification:withCompletionHandler:))]
        fn will_present(
            &self,
            _c: &UNUserNotificationCenter,
            _n: &UNNotification,
            done: &DynBlock<dyn Fn(UNNotificationPresentationOptions)>,
        ) {
            done.call((UNNotificationPresentationOptions::empty(),));
        }
    }
);

pub fn init(app: AppHandle) {
    let _ = APP.set(app);
    let center = UNUserNotificationCenter::currentNotificationCenter();
    let notes: Retained<Notes> = unsafe { msg_send![Notes::alloc(), init] };
    center.setDelegate(Some(ProtocolObject::from_ref(&*notes)));
    std::mem::forget(notes); // the delegate is weak: it lives as long as the app
    let asked = RcBlock::new(|ok: Bool, e: *mut NSError| {
        if !ok.as_bool() {
            let why = unsafe { e.as_ref() }.map(|e| e.localizedDescription().to_string()).unwrap_or_default();
            eprintln!("notifications not allowed: {why}");
        }
    });
    center.requestAuthorizationWithOptions_completionHandler(
        UNAuthorizationOptions::Alert | UNAuthorizationOptions::Sound | UNAuthorizationOptions::Badge,
        &asked,
    );
}

// key: the chat a click opens ("" none). Fire and forget: macOS keeps it in Notification Center.
pub fn show(title: &str, body: &str, key: &str) {
    let c = UNMutableNotificationContent::new();
    c.setTitle(&NSString::from_str(title));
    c.setBody(&NSString::from_str(body));
    c.setSound(Some(&UNNotificationSound::defaultSound()));
    let nanos = std::time::SystemTime::now().duration_since(std::time::UNIX_EPOCH).map_or(0, |d| d.as_nanos());
    let id = format!("{nanos}.{} {key}", SEQ.fetch_add(1, Ordering::Relaxed));
    let r = UNNotificationRequest::requestWithIdentifier_content_trigger(&NSString::from_str(&id), &c, None);
    UNUserNotificationCenter::currentNotificationCenter().addNotificationRequest_withCompletionHandler(&r, None);
}

// The window to the front, then the page opens the chat (window.ddNotify, main.tsx).
fn open(key: String) {
    let Some(w) = APP.get().and_then(|a| a.get_webview_window("main")) else { return };
    let _ = (w.show(), w.unminimize(), w.set_focus());
    if key.is_empty() { return; }
    if LOADED.load(Ordering::SeqCst) {
        let _ = w.eval(format!("window.ddNotify?.({})", serde_json::to_string(&key).unwrap()));
    } else {
        *PENDING.lock().unwrap() = Some(key);
    }
}

pub fn loaded(w: &Webview) {
    LOADED.store(true, Ordering::SeqCst);
    if let Some(key) = PENDING.lock().unwrap().take() {
        let _ = w.eval(format!("window.ddNotify?.({})", serde_json::to_string(&key).unwrap()));
    }
}
