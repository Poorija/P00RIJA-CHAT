// P00RIJA Chat — end-to-end encrypted messenger.
// Copyright (C) 2026 Poorija <p00rija@tutamail.com>
//
// Licensed under the GNU Affero General Public License, version 3 only.
// See LICENSE for the full text. Section 13 matters here: run a modified
// version as a network service and its users are entitled to your source.

//! Keeping the screen out of screenshots and screen recordings on a phone.
//!
//! Android has the one switch that does this properly: `FLAG_SECURE` on the
//! window. The system then refuses screenshots and screen recording of it and
//! shows a blank card in the recent-apps list. It is a window flag, so it
//! needs the Activity — which, as with the secure store, Rust cannot find by
//! itself; MainActivity hands it over at startup.
//!
//! The Kotlin half also remembers the choice, so the flag is on from the very
//! first frame of the next start, before the web view has drawn anything.
//!
//! iOS has no equivalent — an app cannot refuse a screenshot there — and the
//! module says so rather than pretending.

#[cfg(target_os = "android")]
mod platform {
    use jni::objects::{GlobalRef, JClass, JObject, JValue};
    use jni::{JNIEnv, JavaVM};
    use std::sync::Mutex;

    /* Replaced at every registration: an Activity recreated while the process
       lived on registers again, and the flag must go on its window, not on the
       one that was destroyed. */
    static BRIDGE: Mutex<Option<Bridge>> = Mutex::new(None);

    struct Bridge {
        vm: JavaVM,
        activity: GlobalRef,
        /// Kept from the registering call, for the same class-loader reason
        /// the secure store gives: FindClass off the main thread cannot see
        /// the application's own classes.
        class: GlobalRef,
    }

    #[no_mangle]
    pub extern "system" fn Java_com_p00rija_chat_ScreenGuard_nativeRegister(
        env: JNIEnv,
        class: JClass,
        activity: JObject,
    ) {
        let Ok(vm) = env.get_java_vm() else { return };
        let Ok(activity) = env.new_global_ref(activity) else { return };
        let Ok(class) = env.new_global_ref(class) else { return };
        if let Ok(mut slot) = BRIDGE.lock() {
            *slot = Some(Bridge { vm, activity, class });
        }
    }

    pub fn apply(enabled: bool) -> Result<bool, String> {
        let guard = BRIDGE.lock().map_err(|_| "the screen guard bridge is poisoned".to_string())?;
        let bridge = guard
            .as_ref()
            .ok_or_else(|| "the screen guard bridge was never registered".to_string())?;
        let mut env = bridge
            .vm
            .attach_current_thread()
            .map_err(|error| format!("attach failed: {error}"))?;
        let class = <&JClass>::from(bridge.class.as_obj());
        let result = env.call_static_method(
            class,
            "apply",
            "(Landroid/app/Activity;Z)V",
            &[JValue::Object(bridge.activity.as_obj()), JValue::Bool(u8::from(enabled))],
        );
        if env.exception_check().unwrap_or(false) {
            let _ = env.exception_describe();
            let _ = env.exception_clear();
        }
        result.map(|_| true).map_err(|error| error.to_string())
    }
}

/* iOS: the app switcher shows a picture iOS takes as the app goes inactive,
   before the page hears anything. The native app answers the system's own
   "will resign active" notice by hiding its view (the window's dark background
   is what the picture then shows) and shows it again on "did become active". */
#[cfg(target_os = "ios")]
mod platform {
    use objc2::ffi;
    use objc2::msg_send;
    use objc2::runtime::{AnyClass, AnyObject, ClassBuilder, Sel};
    use objc2::sel;
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::Once;

    static ENABLED: AtomicBool = AtomicBool::new(false);
    static INSTALL: Once = Once::new();

    unsafe fn root_view() -> *mut AnyObject {
        let Some(app_class) = AnyClass::get(c"UIApplication") else { return std::ptr::null_mut() };
        let app: *mut AnyObject = msg_send![app_class, sharedApplication];
        if app.is_null() { return std::ptr::null_mut(); }
        let mut window: *mut AnyObject = msg_send![&*app, keyWindow];
        if window.is_null() {
            let windows: *mut AnyObject = msg_send![&*app, windows];
            if !windows.is_null() { window = msg_send![&*windows, firstObject]; }
        }
        if window.is_null() { return std::ptr::null_mut(); }
        let controller: *mut AnyObject = msg_send![&*window, rootViewController];
        if controller.is_null() { return std::ptr::null_mut(); }
        msg_send![&*controller, view]
    }

    extern "C-unwind" fn will_resign(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        if !ENABLED.load(Ordering::Relaxed) { return; }
        unsafe {
            let view = root_view();
            if !view.is_null() { let _: () = msg_send![&*view, setHidden: true]; }
        }
    }

    extern "C-unwind" fn did_become(_this: &AnyObject, _cmd: Sel, _note: *mut AnyObject) {
        unsafe {
            let view = root_view();
            if !view.is_null() { let _: () = msg_send![&*view, setHidden: false]; }
        }
    }

    fn install() {
        INSTALL.call_once(|| unsafe {
            let Some(superclass) = AnyClass::get(c"NSObject") else { return };
            let Some(mut builder) = ClassBuilder::new(c"PoorijaScreenGuardObserver", superclass) else { return };
            builder.add_method(sel!(willResign:), will_resign as extern "C-unwind" fn(_, _, _));
            builder.add_method(sel!(didBecome:), did_become as extern "C-unwind" fn(_, _, _));
            let class = builder.register();
            let observer: *mut AnyObject = msg_send![class, new];
            let Some(center_class) = AnyClass::get(c"NSNotificationCenter") else { return };
            let center: *mut AnyObject = msg_send![center_class, defaultCenter];
            let Some(string_class) = AnyClass::get(c"NSString") else { return };
            let resign: *mut AnyObject = msg_send![string_class, stringWithUTF8String: c"UIApplicationWillResignActiveNotification".as_ptr()];
            let become_: *mut AnyObject = msg_send![string_class, stringWithUTF8String: c"UIApplicationDidBecomeActiveNotification".as_ptr()];
            let nothing: *mut AnyObject = std::ptr::null_mut();
            let _: () = msg_send![&*center, addObserver: observer, selector: sel!(willResign:), name: resign, object: nothing];
            let _: () = msg_send![&*center, addObserver: observer, selector: sel!(didBecome:), name: become_, object: nothing];
            let _ = ffi::objc_retain(observer);
        });
    }

    pub fn apply(enabled: bool) -> Result<bool, String> {
        ENABLED.store(enabled, Ordering::Relaxed);
        install();
        Ok(enabled)
    }
}

#[cfg(not(any(target_os = "android", target_os = "ios")))]
mod platform {
    /// Nothing to switch on this platform from here: the desktop uses the
    /// window's own content protection (lib.rs).
    pub fn apply(_enabled: bool) -> Result<bool, String> {
        Ok(false)
    }
}

/// Turns the guard on or off. `Ok(true)` means the platform now enforces it.
pub fn apply(enabled: bool) -> Result<bool, String> {
    platform::apply(enabled)
}
