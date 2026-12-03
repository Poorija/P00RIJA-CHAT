// P00RIJA Chat — end-to-end encrypted messenger.
// Copyright (C) 2026 Poorija <p00rija@tutamail.com>
//
// Licensed under the GNU Affero General Public License, version 3 only.
// See LICENSE for the full text. Section 13 matters here: run a modified
// version as a network service and its users are entitled to your source.

//! Notifications on iOS while the app is closed: APNs, the only route Apple
//! allows. The app asks UIKit for a device token; the token reaches the app
//! delegate, which Tauri's runtime owns and which does not answer that call, so
//! the two delegate methods are added to its class here, at start, through the
//! Objective-C runtime. The webview hands the token to the relay
//! (js/app.js reconcileNativePush), which sends through APNs once the publisher
//! has given it an APNs key (scripts/lib/native-push.js). The notice says only
//! that something arrived. No Swift and no extra framework: plain runtime calls.

#[cfg(target_os = "ios")]
mod platform {
    use objc2::ffi;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, Imp, Sel};
    use objc2::sel;
    use std::ffi::CStr;
    use std::sync::Mutex;

    static TOKEN: Mutex<String> = Mutex::new(String::new());
    static FAILURE: Mutex<String> = Mutex::new(String::new());
    static INSTALLED: Mutex<bool> = Mutex::new(false);

    unsafe extern "C-unwind" fn did_register(_this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject, data: *mut AnyObject) {
        if data.is_null() {
            return;
        }
        let length: usize = msg_send![&*data, length];
        let bytes: *const u8 = msg_send![&*data, bytes];
        if bytes.is_null() || length == 0 {
            return;
        }
        let slice = std::slice::from_raw_parts(bytes, length);
        let hex: String = slice.iter().map(|byte| format!("{byte:02x}")).collect();
        if let Ok(mut token) = TOKEN.lock() {
            *token = hex;
        }
    }

    unsafe extern "C-unwind" fn did_fail(_this: *mut AnyObject, _cmd: Sel, _app: *mut AnyObject, error: *mut AnyObject) {
        let mut text = String::from("registration failed");
        if !error.is_null() {
            let description: *mut AnyObject = msg_send![&*error, localizedDescription];
            if !description.is_null() {
                let utf8: *const std::os::raw::c_char = msg_send![&*description, UTF8String];
                if !utf8.is_null() {
                    text = CStr::from_ptr(utf8).to_string_lossy().into_owned();
                }
            }
        }
        if let Ok(mut failure) = FAILURE.lock() {
            *failure = text;
        }
    }

    /// Adds the two delegate methods. Main thread only (UIKit).
    pub unsafe fn install() {
        let Ok(mut installed) = INSTALLED.lock() else { return };
        if *installed {
            return;
        }
        let Some(app_class) = AnyClass::get(c"UIApplication") else { return };
        let app: *mut AnyObject = msg_send![app_class, sharedApplication];
        if app.is_null() {
            return;
        }
        let delegate: *mut AnyObject = msg_send![&*app, delegate];
        if delegate.is_null() {
            return;
        }
        let class = ffi::object_getClass(delegate) as *mut AnyClass;
        let types = c"v@:@@";
        let register: Imp = std::mem::transmute(
            did_register as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
        );
        let fail: Imp = std::mem::transmute(
            did_fail as unsafe extern "C-unwind" fn(*mut AnyObject, Sel, *mut AnyObject, *mut AnyObject),
        );
        ffi::class_addMethod(class, sel!(application:didRegisterForRemoteNotificationsWithDeviceToken:), register, types.as_ptr());
        ffi::class_addMethod(class, sel!(application:didFailToRegisterForRemoteNotificationsWithError:), fail, types.as_ptr());
        /* UIKit asks a delegate what it answers when the delegate is set; set
           it again so the new methods are seen. */
        let _: () = msg_send![&*app, setDelegate: delegate];
        *installed = true;
    }

    /// Asks APNs for a token. Main thread only.
    pub unsafe fn register() {
        install();
        let Some(app_class) = AnyClass::get(c"UIApplication") else { return };
        let app: *mut AnyObject = msg_send![app_class, sharedApplication];
        if !app.is_null() {
            let _: () = msg_send![&*app, registerForRemoteNotifications];
        }
    }

    pub fn token() -> String {
        TOKEN.lock().map(|token| token.clone()).unwrap_or_default()
    }

    pub fn failure() -> String {
        FAILURE.lock().map(|failure| failure.clone()).unwrap_or_default()
    }

    /// Whether this build talks to APNs' development servers: a build signed
    /// for development carries aps-environment "development" in its embedded
    /// provisioning profile; an App Store build has no such file.
    pub fn sandbox() -> bool {
        let Ok(exe) = std::env::current_exe() else { return false };
        let Some(bundle) = exe.parent() else { return false };
        let Ok(bytes) = std::fs::read(bundle.join("embedded.mobileprovision")) else { return false };
        let text = String::from_utf8_lossy(&bytes);
        let Some(at) = text.find("<key>aps-environment</key>") else { return false };
        text[at..].chars().take(120).collect::<String>().contains("development")
    }
}

#[derive(serde::Serialize)]
pub struct NativePushStatus {
    /// "android", "ios" or "" (desktop).
    pub platform: &'static str,
    /// The FCM or APNs token, "" while there is none.
    pub token: String,
    /// iOS: the token belongs to APNs' development servers.
    pub sandbox: bool,
    /// Why there is no token, when the system said.
    pub error: String,
}

pub fn status_empty() -> NativePushStatus {
    NativePushStatus { platform: "", token: String::new(), sandbox: false, error: String::new() }
}

pub fn status() -> NativePushStatus {
    #[cfg(target_os = "android")]
    {
        return NativePushStatus { platform: "android", token: crate::mobile_unifiedpush::fcm_token(), sandbox: false, error: String::new() };
    }
    #[cfg(target_os = "ios")]
    {
        return NativePushStatus { platform: "ios", token: platform::token(), sandbox: platform::sandbox(), error: platform::failure() };
    }
    #[allow(unreachable_code)]
    NativePushStatus { platform: "", token: String::new(), sandbox: false, error: String::new() }
}

/// iOS: asks for a token (the answer arrives at the delegate a moment later).
/// Android: nothing to ask; FCM hands the token out on request.
pub fn register<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {
    #[cfg(target_os = "ios")]
    {
        let _ = _app.run_on_main_thread(|| unsafe { platform::register() });
    }
}

/// Installed at start so a token issued before the webview asks is not lost.
pub fn install<R: tauri::Runtime>(_app: &tauri::AppHandle<R>) {
    #[cfg(target_os = "ios")]
    {
        let _ = _app.run_on_main_thread(|| unsafe { platform::install() });
    }
}
