/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
package com.p00rija.chat

import android.app.NotificationChannel
import android.app.NotificationManager
import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import android.content.pm.PackageManager
import android.os.Build
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat

/**
 * Waking this app without Google in the path.
 *
 * Android's WebView implements service workers but does not expose the Push
 * API to them -- that is a Chrome feature, not a WebView one -- so the browser
 * build's push route simply does not exist inside the native shell. FCM is one
 * answer and puts Google back in the middle of a suite whose whole premise is
 * that nothing but the chosen relay sees any traffic. UnifiedPush is the
 * other: a distributor app the person installed and chose holds the socket,
 * and the relay POSTs to a URL that distributor hands out.
 *
 * Spoken here as raw broadcasts rather than through the connector library. The
 * protocol is four intents wide, and a dependency that exists to send four
 * intents is a dependency to audit for no benefit.
 *
 * WHAT THE DISTRIBUTOR LEARNS
 *
 * That something arrived, and when. The payload the relay sends names no
 * sender, no recipient and no message -- see sendPushNotification in the
 * relay, and the suite that asserts all three absences. Choosing the
 * distributor is the person's decision, which is the entire point of
 * preferring this over a channel they cannot opt out of.
 */
object UnifiedPush {

    private const val PREFS = "p00rija_unifiedpush"
    private const val KEY_ENDPOINT = "endpoint"
    private const val KEY_DISTRIBUTOR = "distributor"
    /** Identifies this app to the distributor; any stable string will do. */
    private const val INSTANCE = "p00rija-chat"
    private const val CHANNEL_ID = "poorija_messages"
    const val EXTRA_ACCOUNT = "poorija_account"

    // The UnifiedPush v2 intent vocabulary.
    const val ACTION_MESSAGE = "org.unifiedpush.android.connector.MESSAGE"
    const val ACTION_NEW_ENDPOINT = "org.unifiedpush.android.connector.NEW_ENDPOINT"
    const val ACTION_UNREGISTERED = "org.unifiedpush.android.connector.UNREGISTERED"
    const val ACTION_REGISTRATION_FAILED = "org.unifiedpush.android.connector.REGISTRATION_FAILED"
    private const val ACTION_REGISTER = "org.unifiedpush.android.distributor.REGISTER"
    private const val ACTION_UNREGISTER = "org.unifiedpush.android.distributor.UNREGISTER"
    private const val ACTION_MESSAGE_ACK = "org.unifiedpush.android.distributor.MESSAGE_ACK"

    /** Hands the virtual machine and the Activity to Rust, once. Same reason
     *  as SecureStore: nothing on the Rust side can find them by itself. */
    @JvmStatic
    external fun nativeRegister(context: Context)

    private fun prefs(context: Context) =
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)

    /**
     * Every installed app that can act as a distributor.
     *
     * Returned rather than picked for them: which app holds a socket to which
     * server on their behalf is exactly the choice this feature exists to give
     * back, and choosing silently would be the same paternalism as FCM with a
     * different logo.
     */
    @JvmStatic
    fun distributors(context: Context): List<String> {
        val intent = Intent(ACTION_REGISTER)
        return context.packageManager
            .queryBroadcastReceivers(intent, 0)
            .mapNotNull { it.activityInfo?.packageName }
            .distinct()
    }

    /** The endpoint the distributor gave us, or empty before one has. */
    /* Whether Android lets this app run when a push comes in. ntfy wakes the app
       with a broadcast, and a phone that "optimises" the app's battery, or (on
       Xiaomi, Oppo, Vivo, Huawei) has not given it autostart, drops that
       broadcast while the app is closed: notices then came only sometimes. */
    @JvmStatic
    fun backgroundAllowed(context: Context): String {
        val power = context.getSystemService(Context.POWER_SERVICE) as? android.os.PowerManager
        return if (power?.isIgnoringBatteryOptimizations(context.packageName) == true) "yes" else "no"
    }

    /* Opens the system screens that give it: the battery exemption request, and
       the maker's autostart list where there is one. Returns what was opened. */
    @JvmStatic
    fun openBackgroundSettings(context: Context): String {
        val opened = mutableListOf<String>()
        val start = { intent: Intent ->
            try {
                intent.addFlags(Intent.FLAG_ACTIVITY_NEW_TASK)
                context.startActivity(intent); true
            } catch (_: Throwable) { false }
        }
        val maker = Build.MANUFACTURER.lowercase()
        val autostart = listOf(
            "xiaomi" to android.content.ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            "redmi" to android.content.ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            "poco" to android.content.ComponentName("com.miui.securitycenter", "com.miui.permcenter.autostart.AutoStartManagementActivity"),
            "oppo" to android.content.ComponentName("com.coloros.safecenter", "com.coloros.safecenter.permission.startup.StartupAppListActivity"),
            "vivo" to android.content.ComponentName("com.vivo.permissionmanager", "com.vivo.permissionmanager.activity.BgStartUpManagerActivity"),
            "huawei" to android.content.ComponentName("com.huawei.systemmanager", "com.huawei.systemmanager.startupmgr.ui.StartupNormalAppListActivity"),
        ).firstOrNull { maker.contains(it.first) }?.second
        if (autostart != null && start(Intent().setComponent(autostart))) opened.add("autostart")
        if (backgroundAllowed(context) != "yes") {
            val request = Intent(android.provider.Settings.ACTION_REQUEST_IGNORE_BATTERY_OPTIMIZATIONS, android.net.Uri.parse("package:${context.packageName}"))
            if (start(request)) opened.add("battery")
            else if (start(Intent(android.provider.Settings.ACTION_IGNORE_BATTERY_OPTIMIZATION_SETTINGS))) opened.add("battery-list")
        }
        if (opened.isEmpty()) {
            if (start(Intent(android.provider.Settings.ACTION_APPLICATION_DETAILS_SETTINGS, android.net.Uri.parse("package:${context.packageName}")))) opened.add("details")
        }
        return opened.joinToString(",")
    }

    /* The FCM token, for Rust (mobile_unifiedpush.rs fcm_token). */
    @JvmStatic
    fun fcmToken(context: Context): String = PushService.token(context)

    @JvmStatic
    fun endpoint(context: Context): String =
        prefs(context).getString(KEY_ENDPOINT, "") ?: ""

    @JvmStatic
    fun distributor(context: Context): String =
        prefs(context).getString(KEY_DISTRIBUTOR, "") ?: ""

    /**
     * Asks a distributor for an endpoint.
     *
     * The answer arrives later, as a NEW_ENDPOINT broadcast, because the
     * distributor has to talk to its own server first. Returns whether the
     * request could be sent at all -- false means nothing on this phone can
     * act as a distributor, which is a thing to tell the person rather than
     * retry forever.
     */
    @JvmStatic
    fun register(context: Context, distributorPackage: String): Boolean {
        val target = distributorPackage.ifEmpty { distributors(context).firstOrNull().orEmpty() }
        if (target.isEmpty()) return false
        prefs(context).edit().putString(KEY_DISTRIBUTOR, target).apply()
        val intent = Intent(ACTION_REGISTER).apply {
            `package` = target
            putExtra("token", INSTANCE)
            putExtra("application", context.packageName)
            /* UnifiedPush AND_3: the distributor learns which app is asking from
               this PendingIntent's creator instead of trusting the "application"
               string. Current ntfy releases want it; older ones ignore it. */
            putExtra("pi", appIdentity(context))
        }
        context.sendBroadcast(intent)
        return true
    }

    /** Gives the endpoint back and forgets it. */
    @JvmStatic
    fun unregister(context: Context) {
        val target = distributor(context)
        if (target.isNotEmpty()) {
            context.sendBroadcast(Intent(ACTION_UNREGISTER).apply {
                `package` = target
                putExtra("token", INSTANCE)
                putExtra("pi", appIdentity(context))
            })
        }
        prefs(context).edit().remove(KEY_ENDPOINT).remove(KEY_DISTRIBUTOR).apply()
    }

    /** The AND_3 proof of who is asking: a PendingIntent only this app can create. */
    private fun appIdentity(context: Context): PendingIntent =
        PendingIntent.getBroadcast(
            context, 0, Intent("org.unifiedpush.dummy_app"),
            PendingIntent.FLAG_IMMUTABLE
        )

    /** AND_3: tell the distributor the message arrived, so it does not resend it. */
    internal fun acknowledge(context: Context, id: String) {
        val target = distributor(context)
        if (target.isEmpty() || id.isEmpty()) return
        context.sendBroadcast(Intent(ACTION_MESSAGE_ACK).apply {
            `package` = target
            putExtra("token", INSTANCE)
            putExtra("id", id)
        })
    }

    private fun persian(context: Context): Boolean =
        context.resources.configuration.locales.get(0)?.language == "fa"

    internal fun storeEndpoint(context: Context, endpoint: String) {
        prefs(context).edit().putString(KEY_ENDPOINT, endpoint).apply()
    }

    internal fun clearEndpoint(context: Context) {
        prefs(context).edit().remove(KEY_ENDPOINT).apply()
    }

    /**
     * Raises the notification a push is for.
     *
     * Deliberately says nothing beyond "something arrived". The bytes that
     * came through the distributor contain no sender and no text -- there is
     * nothing more to say, and inventing a name here would be a lie that a
     * lock screen makes very public.
     */
    /* title/body: what an FCM message said (PushService.kt); a UnifiedPush
       notice has none and uses the fixed line. */
    @JvmStatic
    @JvmOverloads
    internal fun notifyArrival(context: Context, title: String? = null, body: String? = null) {
        notifyPayload(context, null, title, body)
    }

    /* A push as the relay sent it: the same JSON ntfy and FCM carry. With the
       person's switches on and the keys here (NoticeHint.kt) it says who wrote
       and what, as a messenger's notice does; otherwise a plain "New message",
       never "open the app". */
    @JvmStatic
    fun notifyPayload(context: Context, payload: org.json.JSONObject?, fallbackTitle: String? = null, fallbackBody: String? = null) {
        val fa = persian(context) || payload?.optString("lang")?.startsWith("fa") == true
        val kind = payload?.optJSONObject("data")?.optString("kind") ?: payload?.optString("kind").orEmpty()
        val hint = payload?.opt("hint")?.let { value ->
            when (value) {
                is org.json.JSONObject -> value
                is String -> try { org.json.JSONObject(value) } catch (_: Throwable) { null }
                else -> null
            }
        }
        val said = try { NoticeHint.read(context, hint, fa) } catch (_: Throwable) { null }
        val call = kind.startsWith("call") || kind.startsWith("gcall")
        val plain = if (call) (payload?.optString("body")?.takeIf { it.isNotBlank() } ?: fallbackBody ?: (if (fa) "تماس ورودی" else "Incoming call"))
            else (if (fa) "پیام جدید" else "New message")
        if (call) {
            showCall(context, said?.title ?: fallbackTitle ?: "P00RIJA Chat", said?.body ?: plain, said != null, said?.owner.orEmpty(), said?.label.orEmpty())
            return
        }
        /* A message: one notice of its own in the account's group (NoticeStack). */
        ensureChannel(context)
        NoticeStack.add(
            context,
            NoticeStack.Arrival(
                owner = said?.owner.orEmpty(),
                label = said?.label.orEmpty(),
                name = said?.name.orEmpty(),
                line = said?.line.orEmpty(),
                mid = said?.id.orEmpty(),
                route = "push",
                revealing = said != null,
                pic = said?.pic.orEmpty(),
            ),
            CHANNEL_ID,
            fa,
        )
        acknowledge(payload)
    }

    /* The notice is on the screen: hand the relay's one-time token back, so the
       sender sees two ticks while this app is still closed (24-push-acks.js).
       Only to an https address ending in /chat-push-ack, never with cookies;
       a failure costs nothing but the early tick. */
    private fun acknowledge(payload: org.json.JSONObject?) {
        val token = payload?.optString("ack").orEmpty()
        val address = payload?.optString("au").orEmpty()
        if (!Regex("^[A-Za-z0-9_-]{16,64}$").matches(token)) return
        val url = try { java.net.URL(address) } catch (_: Throwable) { return }
        if (url.protocol != "https" || !url.path.endsWith("/chat-push-ack")) return
        Thread {
            try {
                val connection = url.openConnection() as java.net.HttpURLConnection
                connection.requestMethod = "POST"
                connection.connectTimeout = 10000
                connection.readTimeout = 10000
                connection.doOutput = true
                connection.useCaches = false
                connection.setRequestProperty("Content-Type", "text/plain")
                connection.outputStream.use { it.write(token.toByteArray(Charsets.US_ASCII)) }
                connection.responseCode
                connection.disconnect()
            } catch (_: Throwable) { /* the early tick only */ }
        }.start()
    }

    /* The notice for a message the app itself read over its open connection
       while it was in the background (NoticeHint.showFromApp): the same stack,
       so the relay's push for the same message updates it instead of adding a
       second one. */
    fun showLocal(context: Context, title: String, body: String, revealing: Boolean, who: String?, owner: String, label: String,
                  name: String = "", line: String = "", mid: String = "", pic: String = "") {
        ensureChannel(context)
        NoticeStack.add(
            context,
            NoticeStack.Arrival(owner, label, name.ifEmpty { if (revealing) who.orEmpty() else "" }, line, mid, "app", revealing, pic),
            CHANNEL_ID,
            persian(context),
        )
    }

    /* A call: one notice of its own that the next call replaces, apart from
       the message stack. */
    private fun showCall(context: Context, title: String, body: String, revealing: Boolean, owner: String = "", label: String = "") {
        ensureChannel(context)
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)
            ?.apply {
                flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
                if (owner.isNotEmpty()) putExtra(EXTRA_ACCOUNT, owner)
            }
        val pending = launch?.let {
            PendingIntent.getActivity(
                context, owner.hashCode(), it,
                PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE
            )
        }
        val notification = NotificationCompat.Builder(context, CHANNEL_ID)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().bigText(body))
            .apply { if (label.isNotBlank()) setSubText(label) }
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setAutoCancel(true)
            .setCategory(NotificationCompat.CATEGORY_CALL)
            // A notice that names somebody is hidden on the lock screen until
            // it is unlocked (PRIVATE); a plain one shows as is.
            .setVisibility(if (revealing) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .apply { if (pending != null) setContentIntent(pending) }
            .build()
        try {
            NotificationManagerCompat.from(context).notify("poorija-call", 0, notification)
        } catch (error: Throwable) {
            /* Everything is caught, not only a refused POST_NOTIFICATIONS: a
               notice that throws and vanishes without a trace cannot be
               diagnosed. The call is still offered when the app opens. */
            android.util.Log.w("P00RIJA", "could not post the call notice: $error")
        }
    }

    /* Made at start (MainActivity) as well: an FCM notice the system shows while
       the app is closed is posted to this channel and needs it to exist. */
    @JvmStatic
    fun ensureChannel(context: Context) {
        if (Build.VERSION.SDK_INT < Build.VERSION_CODES.O) return
        val manager = context.getSystemService(NotificationManager::class.java) ?: return
        if (manager.getNotificationChannel(CHANNEL_ID) != null) return
        manager.createNotificationChannel(
            NotificationChannel(CHANNEL_ID, "Messages", NotificationManager.IMPORTANCE_HIGH).apply {
                description = "Tells you a message is waiting. It never carries the message."
                setShowBadge(true)
            }
        )
    }
}

/**
 * The four broadcasts a distributor sends back.
 *
 * Registered in the manifest rather than at runtime so a push can wake the app
 * from cold -- which is the entire point, and a receiver registered in code
 * dies with the process that registered it.
 */
class UnifiedPushReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        when (intent.action) {
            UnifiedPush.ACTION_NEW_ENDPOINT -> {
                val endpoint = intent.getStringExtra("endpoint").orEmpty()
                if (endpoint.isNotEmpty()) {
                    UnifiedPush.storeEndpoint(context, endpoint)
                    /* The webview registers it with the relay, because only it
                       holds the identity key the relay demands proof from. It
                       reads this the next time it looks; nothing is pushed at
                       it here, since the process may have no window at all. */
                }
            }
            UnifiedPush.ACTION_MESSAGE -> {
                /* The UnifiedPush spec names the body "bytesMessage" (what ntfy
                   sends); "bytes" and the string "message" are read too for
                   other distributors. Reading only "bytes" lost every body: the
                   notice fell back to the plain line in the phone's language. */
                val bytes = intent.getByteArrayExtra("bytesMessage")
                    ?: intent.getByteArrayExtra("bytes")
                    ?: intent.getStringExtra("message")?.toByteArray(Charsets.UTF_8)
                val payload = try { bytes?.let { org.json.JSONObject(String(it, Charsets.UTF_8)) } } catch (_: Throwable) { null }
                UnifiedPush.notifyPayload(context, payload)
                UnifiedPush.acknowledge(context, intent.getStringExtra("id").orEmpty())
            }
            UnifiedPush.ACTION_UNREGISTERED,
            UnifiedPush.ACTION_REGISTRATION_FAILED -> UnifiedPush.clearEndpoint(context)
        }
    }
}

/**
 * UnifiedPush AND_3 "raise to foreground": the distributor binds this service
 * for a few seconds before it sends a message.
 *
 * Binding is what brings a closed app back: Android does not deliver a
 * broadcast to an app the system or the person has stopped (swiped away on
 * phones that stop apps, or force-stopped), but it does start a service that
 * another app binds, and starting it takes the app out of the stopped state.
 * Without this, ntfy logged "targetHasService=false", sent the broadcast, and a
 * stopped app never saw it. The bind also lends the distributor's foreground
 * importance, so the notice is raised at once.
 */
class RaiseToForegroundService : android.app.Service() {
    override fun onBind(intent: Intent?): android.os.IBinder = binder

    private companion object {
        val binder = android.os.Binder()
    }
}
