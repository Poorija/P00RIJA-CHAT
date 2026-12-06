/*
 * P00RIJA Chat — end-to-end encrypted messenger.
 * Copyright (C) 2026 Poorija <p00rija@tutamail.com>
 *
 * Licensed under the GNU Affero General Public License, version 3 only.
 * See LICENSE for the full text. Section 13 matters here: run a modified
 * version as a network service and its users are entitled to your source.
 */
package com.p00rija.chat

import android.app.PendingIntent
import android.content.BroadcastReceiver
import android.content.Context
import android.content.Intent
import androidx.core.app.NotificationCompat
import androidx.core.app.NotificationManagerCompat
import org.json.JSONArray
import org.json.JSONObject

/**
 * Message notices that pile up the way a messenger's do.
 *
 * Until 2.23 each notice replaced the one before it, so five messages left one
 * notice saying only the last. Now each message is its own notice, in the
 * order it came, inside one group per chat account. A notice says who wrote
 * on its title and the message on the line below; with several accounts on
 * this phone the title names the account first ("Account → Sara"), and the
 * sender's picture is shown beside it. Only with the name and the message
 * both off does the summary count: "5 new messages".
 * Expanding the group shows every message on its own.
 *
 * The same message can reach this phone twice -- read over the open connection
 * while the app is in the background, and pushed by the relay as well. Both
 * routes carry the message's short id when the message half is on (the app's
 * own notice always, the push inside its sealed part), and the second report
 * updates the first instead of adding a notice. Without an id (only the name
 * on, or nothing on) a report from the other route for the same name within
 * 30 seconds is taken for the same message.
 *
 * Kept in this app's private storage: the lines only exist when the person
 * asked for them on the notice anyway, and opening the app clears them.
 */
object NoticeStack {
    private const val PREFS = "p00rija_notice_stack"
    private const val COUNTER = "n"
    private const val MAX_KEPT = 50
    private const val MAX_SHOWN = 20
    private const val SAME_WINDOW_MS = 30_000L
    const val SUMMARY_ID = 0
    const val ACTION_DISMISSED = "com.p00rija.chat.NOTICE_DISMISSED"
    private const val EXTRA_OWNER = "owner"
    private const val EXTRA_NID = "nid"

    fun tagFor(owner: String) = "poorija-chat:${owner.ifBlank { "default" }}"
    private fun groupFor(owner: String) = "poorija-chat-group:${owner.ifBlank { "default" }}"
    private fun keyFor(owner: String) = "s:${owner.ifBlank { "default" }}"

    data class Arrival(
        val owner: String,
        val label: String,
        val name: String,
        val line: String,
        val mid: String,
        val route: String,
        val revealing: Boolean,
        val pic: String = "",
    )

    private fun load(context: Context, owner: String): JSONArray =
        try { JSONArray(context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(keyFor(owner), "[]")) } catch (_: Throwable) { JSONArray() }

    private fun save(context: Context, owner: String, list: JSONArray) {
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(keyFor(owner), list.toString()).apply()
    }

    private fun nextId(context: Context): Int {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        /* Ids 1..1_000_000, never SUMMARY_ID; wrapping is harmless because the
           stack is cleared long before. */
        val next = (prefs.getInt(COUNTER, 0) % 1_000_000) + 1
        prefs.edit().putInt(COUNTER, next).commit()
        return next
    }

    /* The entry this arrival is another report of, or -1. */
    private fun sameAs(list: JSONArray, arrival: Arrival, now: Long): Int {
        for (i in list.length() - 1 downTo 0) {
            val item = list.optJSONObject(i) ?: continue
            val mid = item.optString("mid")
            if (arrival.mid.isNotEmpty() && mid.isNotEmpty()) {
                if (mid == arrival.mid) return i
                continue
            }
            if (item.optBoolean("paired")) continue
            if (item.optString("route") == arrival.route) continue
            if (now - item.optLong("at") > SAME_WINDOW_MS) continue
            val name = item.optString("name")
            if (name.isNotEmpty() && arrival.name.isNotEmpty() && name != arrival.name) continue
            return i
        }
        return -1
    }

    /** Adds (or updates) a message notice and redraws the summary. */
    fun add(context: Context, arrival: Arrival, channel: String, persian: Boolean) {
        val now = System.currentTimeMillis()
        val list = load(context, arrival.owner)
        val at = sameAs(list, arrival, now)
        val item: JSONObject
        val fresh: Boolean
        if (at >= 0) {
            item = list.getJSONObject(at)
            if (item.optString("name").isEmpty() && arrival.name.isNotEmpty()) item.put("name", arrival.name)
            if (item.optString("line").isEmpty() && arrival.line.isNotEmpty()) item.put("line", arrival.line)
            if (item.optString("mid").isEmpty() && arrival.mid.isNotEmpty()) item.put("mid", arrival.mid)
            item.put("paired", true)
            if (arrival.revealing) item.put("rev", true)
            fresh = false
        } else {
            item = JSONObject()
                .put("nid", nextId(context))
                .put("at", now)
                .put("name", arrival.name)
                .put("line", arrival.line)
                .put("mid", arrival.mid)
                .put("route", arrival.route)
                .put("rev", arrival.revealing)
            list.put(item)
            fresh = true
        }
        val manager = NotificationManagerCompat.from(context)
        val tag = tagFor(arrival.owner)
        /* Oldest out first once there are too many to keep. */
        while (list.length() > MAX_KEPT) {
            val gone = list.optJSONObject(0)
            if (gone != null) try { manager.cancel(tag, gone.optInt("nid")) } catch (_: Throwable) {}
            list.remove(0)
        }
        save(context, arrival.owner, list)
        try {
            /* A child that has fallen out of the shown window goes; the summary
               still counts it. */
            if (list.length() > MAX_SHOWN) {
                list.optJSONObject(list.length() - MAX_SHOWN - 1)?.let { manager.cancel(tag, it.optInt("nid")) }
            }
            manager.notify(tag, item.getInt("nid"), child(context, arrival, item, channel, persian, alert = fresh))
            manager.notify(tag, SUMMARY_ID, summary(context, arrival, list, channel, persian, alert = fresh))
        } catch (error: Throwable) {
            android.util.Log.w("P00RIJA", "could not post the arrival notice: $error")
        }
    }

    private fun words(persian: Boolean, count: Int, names: List<String>): String {
        val n = if (persian) count.toString().map { if (it in '0'..'9') '۰' + (it - '0') else it }.joinToString("") else count.toString()
        val one = count == 1
        val head = if (persian) "$n پیام جدید" else if (one) "1 new message" else "$n new messages"
        if (names.isEmpty()) return head
        val who = if (names.size <= 2) names.joinToString(if (persian) " و " else ", ")
            else if (persian) "${names.take(2).joinToString("، ")} و ${names.size - 2} نفر دیگر" else "${names.take(2).joinToString(", ")} +${names.size - 2}"
        return if (persian) "$head از $who" else "$head from $who"
    }

    private fun open(context: Context, owner: String): PendingIntent? {
        val launch = context.packageManager.getLaunchIntentForPackage(context.packageName)?.apply {
            flags = Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_CLEAR_TOP
            if (owner.isNotEmpty()) putExtra(UnifiedPush.EXTRA_ACCOUNT, owner)
        } ?: return null
        return PendingIntent.getActivity(context, owner.hashCode(), launch, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun dismissed(context: Context, owner: String, nid: Int): PendingIntent {
        val intent = Intent(context, NoticeDismissReceiver::class.java).apply {
            action = ACTION_DISMISSED
            putExtra(EXTRA_OWNER, owner)
            putExtra(EXTRA_NID, nid)
        }
        return PendingIntent.getBroadcast(context, (owner.hashCode() * 31) + nid, intent, PendingIntent.FLAG_UPDATE_CURRENT or PendingIntent.FLAG_IMMUTABLE)
    }

    private fun plain(persian: Boolean) = if (persian) "پیام جدید" else "New message"

    /* "Account ← Sara" (Persian reads right to left) or "Account → Sara" when
       several accounts share this phone; just "Sara" otherwise. */
    private fun titled(label: String, who: String, persian: Boolean): String = when {
        label.isBlank() -> who
        who.isBlank() -> label
        persian -> "$label ← $who"
        else -> "$label → $who"
    }

    /* The sender's picture (a small data: URL the app put in the notice keys),
       cut round, or null to leave the notice without one. */
    private fun picture(pic: String): android.graphics.Bitmap? {
        if (!pic.startsWith("data:image/")) return null
        return try {
            val bytes = android.util.Base64.decode(pic.substringAfter(','), android.util.Base64.DEFAULT)
            val source = android.graphics.BitmapFactory.decodeByteArray(bytes, 0, bytes.size) ?: return null
            val side = minOf(source.width, source.height)
            val round = android.graphics.Bitmap.createBitmap(side, side, android.graphics.Bitmap.Config.ARGB_8888)
            val canvas = android.graphics.Canvas(round)
            val paint = android.graphics.Paint(android.graphics.Paint.ANTI_ALIAS_FLAG)
            canvas.drawCircle(side / 2f, side / 2f, side / 2f, paint)
            paint.xfermode = android.graphics.PorterDuffXfermode(android.graphics.PorterDuff.Mode.SRC_IN)
            canvas.drawBitmap(source, ((side - source.width) / 2f), ((side - source.height) / 2f), paint)
            round
        } catch (_: Throwable) { null }
    }

    private fun child(context: Context, arrival: Arrival, item: JSONObject, channel: String, persian: Boolean, alert: Boolean): android.app.Notification {
        val name = item.optString("name")
        val line = item.optString("line")
        val title = titled(arrival.label, name, persian).ifEmpty { "P00RIJA Chat" }
        val body = line.ifEmpty { plain(persian) }
        val revealing = item.optBoolean("rev")
        return NotificationCompat.Builder(context, channel)
            .setContentTitle(title)
            .setContentText(body)
            .setStyle(NotificationCompat.BigTextStyle().setBigContentTitle(title).bigText(body))
            .apply { if (name.isNotEmpty()) picture(arrival.pic)?.let { setLargeIcon(it) } }
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setWhen(item.optLong("at"))
            .setShowWhen(true)
            .setSortKey(String.format(java.util.Locale.ROOT, "%012d", item.optLong("at")))
            .setGroup(groupFor(arrival.owner))
            /* The summary rings, once per message; the children stay quiet so
               one message is one sound. */
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
            .setOnlyAlertOnce(!alert)
            .setAutoCancel(true)
            .setVisibility(if (revealing) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .apply { if (revealing) setPublicVersion(publicVersion(context, channel, persian, 1)) }
            .apply { open(context, arrival.owner)?.let { setContentIntent(it) } }
            .setDeleteIntent(dismissed(context, arrival.owner, item.optInt("nid")))
            .build()
    }

    private fun publicVersion(context: Context, channel: String, persian: Boolean, count: Int): android.app.Notification =
        NotificationCompat.Builder(context, channel)
            .setContentTitle("P00RIJA Chat")
            .setContentText(words(persian, count, emptyList()))
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .build()

    private fun summary(context: Context, arrival: Arrival, list: JSONArray, channel: String, persian: Boolean, alert: Boolean): android.app.Notification {
        val items = (0 until list.length()).mapNotNull { list.optJSONObject(it) }
        val count = items.size
        val names = items.map { it.optString("name") }.filter { it.isNotEmpty() }.distinct()
        val head = words(persian, count, emptyList())
        val revealing = items.any { it.optBoolean("rev") }
        val inbox = NotificationCompat.InboxStyle().setBigContentTitle(head)
        val shown = items.takeLast(7)
        var lines = 0
        for (item in shown) {
            val name = item.optString("name")
            val line = item.optString("line")
            val text = when {
                name.isNotEmpty() && line.isNotEmpty() -> "$name: $line"
                line.isNotEmpty() -> line
                else -> ""
            }
            if (text.isNotEmpty()) { inbox.addLine(text); lines += 1 }
        }
        if (arrival.label.isNotBlank()) inbox.setSummaryText(arrival.label)
        val last = shown.lastOrNull()
        /* Collapsed: the count, and the newest line when lines are shown. */
        /* Who wrote (and what) when the person asked for it -- no count then;
           only with both halves off does the summary say how many. */
        val telling = names.isNotEmpty() || lines > 0
        val newestName = items.lastOrNull { it.optString("name").isNotEmpty() }?.optString("name").orEmpty()
        val summaryTitle = if (telling) titled(arrival.label, names.joinToString(if (persian) "، " else ", ").ifEmpty { newestName }, persian).ifEmpty { "P00RIJA Chat" } else titled(arrival.label, "", persian).ifEmpty { "P00RIJA Chat" }
        val collapsedText = if (telling) (last?.optString("line")?.takeIf { it.isNotEmpty() } ?: plain(persian)) else head
        if (telling) inbox.setBigContentTitle(summaryTitle)
        return NotificationCompat.Builder(context, channel)
            .setContentTitle(summaryTitle)
            .setContentText(collapsedText)
            .apply { if (lines > 0) setStyle(inbox) }
            .apply { if (!telling) setNumber(count) }
            .setDefaults(NotificationCompat.DEFAULT_ALL)
            .setSmallIcon(android.R.drawable.stat_notify_chat)
            .setPriority(NotificationCompat.PRIORITY_HIGH)
            .setCategory(NotificationCompat.CATEGORY_MESSAGE)
            .setGroup(groupFor(arrival.owner))
            .setGroupSummary(true)
            .setGroupAlertBehavior(NotificationCompat.GROUP_ALERT_SUMMARY)
            .setOnlyAlertOnce(!alert)
            .setAutoCancel(true)
            .setVisibility(if (revealing) NotificationCompat.VISIBILITY_PRIVATE else NotificationCompat.VISIBILITY_PUBLIC)
            .apply { if (revealing) setPublicVersion(publicVersion(context, channel, persian, count)) }
            .apply { open(context, arrival.owner)?.let { setContentIntent(it) } }
            .setDeleteIntent(dismissed(context, arrival.owner, SUMMARY_ID))
            .build()
    }

    /** One notice swiped away (or the whole group, nid = SUMMARY_ID). */
    fun forget(context: Context, owner: String, nid: Int) {
        if (nid == SUMMARY_ID) { save(context, owner, JSONArray()); return }
        val list = load(context, owner)
        val kept = JSONArray()
        for (i in 0 until list.length()) list.optJSONObject(i)?.takeIf { it.optInt("nid") != nid }?.let { kept.put(it) }
        save(context, owner, kept)
        if (kept.length() == 0) try { NotificationManagerCompat.from(context).cancel(tagFor(owner), SUMMARY_ID) } catch (_: Throwable) {}
    }

    /** One account was removed from this phone: its notices go, and the
        list of them with it. The other accounts' notices stay. */
    @JvmStatic
    fun clearOwner(context: Context, owner: String) {
        val list = load(context, owner)
        val tag = tagFor(owner)
        try {
            val manager = NotificationManagerCompat.from(context)
            for (i in 0 until list.length()) list.optJSONObject(i)?.let { manager.cancel(tag, it.optInt("nid")) }
            manager.cancel(tag, SUMMARY_ID)
        } catch (_: Throwable) {}
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().remove(keyFor(owner)).apply()
    }

    /** The app is open: every message notice has been seen there. */
    @JvmStatic
    fun clearAll(context: Context) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val manager = NotificationManagerCompat.from(context)
        for ((key, value) in prefs.all) {
            if (!key.startsWith("s:")) continue
            val owner = key.removePrefix("s:")
            val list = try { JSONArray(value as String) } catch (_: Throwable) { JSONArray() }
            val tag = tagFor(owner)
            try {
                for (i in 0 until list.length()) list.optJSONObject(i)?.let { manager.cancel(tag, it.optInt("nid")) }
                manager.cancel(tag, SUMMARY_ID)
            } catch (_: Throwable) {}
        }
        val edit = prefs.edit()
        prefs.all.keys.filter { it.startsWith("s:") }.forEach { edit.remove(it) }
        edit.apply()
        /* The single notice earlier versions posted, if one is still up. */
        try { manager.cancel("poorija-chat", 0) } catch (_: Throwable) {}
    }

    internal fun ownerOf(intent: Intent) = intent.getStringExtra(EXTRA_OWNER).orEmpty()
    internal fun nidOf(intent: Intent) = intent.getIntExtra(EXTRA_NID, -1)
}

/** Told when a message notice (or its whole group) is swiped away. */
class NoticeDismissReceiver : BroadcastReceiver() {
    override fun onReceive(context: Context, intent: Intent) {
        if (intent.action != NoticeStack.ACTION_DISMISSED) return
        val nid = NoticeStack.nidOf(intent)
        if (nid < 0) return
        NoticeStack.forget(context, NoticeStack.ownerOf(intent), nid)
    }
}
