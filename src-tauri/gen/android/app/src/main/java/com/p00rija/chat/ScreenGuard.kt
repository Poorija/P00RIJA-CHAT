/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
package com.p00rija.chat

import android.app.Activity
import android.content.Context
import android.view.WindowManager

/**
 * FLAG_SECURE on the app's window: no screenshots, no screen recording, and a
 * blank card in the recent-apps list. Switched from Settings through Rust
 * (mobile_screen_guard.rs) and remembered here, so the next start is covered
 * from its first frame rather than from whenever the web view gets round to it.
 */
object ScreenGuard {
  private const val PREFS = "poorija_screen_guard"
  private const val KEY = "on"

  @JvmStatic external fun nativeRegister(activity: Activity)

  @JvmStatic
  fun enabled(context: Context): Boolean =
    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getBoolean(KEY, false)

  @JvmStatic
  fun apply(activity: Activity, on: Boolean) {
    activity.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putBoolean(KEY, on).apply()
    activity.runOnUiThread { set(activity, on) }
  }

  /* FLAG_SECURE: the recents thumbnail is blank and screenshots are refused.
     And on Android 13+, no thumbnail is taken at all. Also called from
     MainActivity.onResume, so a window recreated while the process lived on
     carries it too. */
  @JvmStatic
  fun set(activity: Activity, on: Boolean) {
    if (on) {
      activity.window.addFlags(WindowManager.LayoutParams.FLAG_SECURE)
    } else {
      activity.window.clearFlags(WindowManager.LayoutParams.FLAG_SECURE)
    }
    if (android.os.Build.VERSION.SDK_INT >= 33) {
      try { activity.setRecentsScreenshotEnabled(!on) } catch (_: Throwable) { /* older vendor builds */ }
    }
  }
}
