/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
package com.p00rija.chat

import android.content.Context
import com.google.android.gms.tasks.Tasks
import com.google.firebase.FirebaseApp
import com.google.firebase.messaging.FirebaseMessaging
import com.google.firebase.messaging.FirebaseMessagingService
import com.google.firebase.messaging.RemoteMessage
import java.util.concurrent.TimeUnit

/**
 * Notifications while the app is closed, through FCM.
 *
 * UnifiedPush (UnifiedPush.kt) keeps Google out of the path and stays the first
 * choice, but several phone makers stop a closed app's broadcast receivers, so on
 * those phones a closed app was never woken. FCM is delivered by the system
 * itself, so it reaches the app there too.
 *
 * What it carries is what every push from the relay carries: that something
 * arrived, in this phone's language. The relay sends it as a notification
 * message, which Android shows by itself while the app is closed or in the
 * background; when the app is in front, it arrives here and is shown the same
 * way as a UnifiedPush notice (one notice that updates, never a pile).
 *
 * Inert unless the build was given the publisher's Firebase file
 * (app/build.gradle.kts): without it there is no FirebaseApp and fcmToken says "".
 */
class PushService : FirebaseMessagingService() {
    override fun onMessageReceived(message: RemoteMessage) {
        /* A data message (scripts/lib/native-push.js): built here, closed app or
           not, from the same fields an ntfy push carries. */
        val data = message.data
        val payload = org.json.JSONObject().apply {
            put("lang", data["lang"] ?: "")
            put("body", data["body"] ?: message.notification?.body ?: "")
            put("data", org.json.JSONObject().put("kind", data["kind"] ?: "chat"))
            data["hint"]?.let { put("hint", it) }
            data["ack"]?.let { put("ack", it) }
            data["au"]?.let { put("au", it) }
        }
        UnifiedPush.notifyPayload(applicationContext, payload, message.notification?.title)
    }

    override fun onNewToken(token: String) {
        /* The webview hands the new token to the relay the next time it looks
           (js/app.js reconcileNativePush); nothing is sent from here, because
           only the webview holds the identity the relay asks proof of. */
        getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_TOKEN, token).apply()
    }

    companion object {
        private const val PREFS = "p00rija_fcm"
        private const val KEY_TOKEN = "token"

        @JvmStatic
        fun available(context: Context): Boolean =
            try { FirebaseApp.getApps(context).isNotEmpty() } catch (_: Throwable) { false }

        /** This phone's FCM token, or "" when there is no Firebase configuration
         *  or it cannot be had. Blocks for up to fifteen seconds: called from a
         *  Rust command thread, never the main one. */
        @JvmStatic
        fun token(context: Context): String {
            if (!available(context)) return ""
            return try {
                val token = Tasks.await(FirebaseMessaging.getInstance().token, 15, TimeUnit.SECONDS) ?: ""
                if (token.isNotEmpty()) {
                    context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(KEY_TOKEN, token).apply()
                }
                token
            } catch (error: Throwable) {
                android.util.Log.w("P00RIJA", "no FCM token: $error")
                context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY_TOKEN, "") ?: ""
            }
        }
    }
}
