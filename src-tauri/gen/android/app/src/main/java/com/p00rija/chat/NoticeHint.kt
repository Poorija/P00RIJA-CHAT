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
import android.util.Base64
import org.json.JSONArray
import org.json.JSONObject
import javax.crypto.Cipher
import javax.crypto.spec.GCMParameterSpec
import javax.crypto.spec.SecretKeySpec

/**
 * Who wrote and what, in the notification, when the person asked for it.
 *
 * The browser build's service worker does this (sw.js noticeFromHint); the
 * native app had nothing in its place, so with "show sender" and "show message"
 * on, its notices still said only that something had arrived. A sender seals a
 * small hint for each receiving device (js/chat/69-notice-hints.js) under keys
 * this device gave them; the relay passes it along unread inside the push. The
 * webview hands the same keys here whenever they change (set, from Rust), with
 * the name this device saved for each contact and the two switches, and this
 * opens the hint exactly as the worker does: AES-256-GCM, 12-byte iv, no AAD;
 * both halves must open under the same contact's keys; a part older than 36
 * hours is refused. Nothing opens without the keys, and the keys are kept only
 * in this app's private storage.
 */
object NoticeHint {
    private const val PREFS = "p00rija_notice"
    private const val KEY = "record"
    private const val FRESH_MS = 36L * 60 * 60 * 1000

    private const val OPEN = "open"
    private const val OPEN_ACCOUNT = "open_account"

    /* One record per chat account ("record:<owner>", owner = profile id, or
       pid:aN for a second or third account), and "open" = the open profile:
       only the open profile's accounts are used, so opening the decoy profile
       does not leave the real contacts' names readable on its lock screen. A
       record with "off" removes that account's keys, and one with "removed" its
       notices too. The single "record" of earlier versions goes. */
    @JvmStatic
    fun set(context: Context, json: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        prefs.remove(KEY)
        val record = try { if (json.isBlank()) null else JSONObject(json) } catch (_: Throwable) { null }
        if (record != null) {
            val owner = record.optString("owner").ifBlank { "default" }
            val profile = record.optString("profile")
            if (profile.isNotBlank()) prefs.putString(OPEN, profile)
            if (record.optBoolean("off")) prefs.remove("$KEY:$owner") else prefs.putString("$KEY:$owner", json)
            /* The account itself left this phone: its notices still on screen go too. */
            if (record.optBoolean("removed")) NoticeStack.clearOwner(context, owner)
        }
        prefs.apply()
    }

    /* The account a tapped notice was for, kept until the webview asks once. */
    @JvmStatic
    fun rememberOpenAccount(context: Context, owner: String?) {
        if (owner.isNullOrBlank()) return
        context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit().putString(OPEN_ACCOUNT, owner).apply()
    }

    @JvmStatic
    fun takeOpenAccount(context: Context): String {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val owner = prefs.getString(OPEN_ACCOUNT, "") ?: ""
        if (owner.isNotEmpty()) prefs.edit().remove(OPEN_ACCOUNT).apply()
        return owner
    }

    /* A notice the app raises itself, for a message that reached it over its
       open connection while it was in the background. The relay pushes too
       whenever the app says it is away (it cannot tell an Android app that still
       reads its socket from an iOS one that does not), so both arrive. Raised
       through the same builder and under the same tag as the pushed one, the
       second replaces the first instead of adding a duplicate; neither route is
       dropped, so a push that never comes cannot cost the notice. */
    @JvmStatic
    fun showFromApp(context: Context, json: String) {
        val record = try { JSONObject(json) } catch (_: Throwable) { return }
        UnifiedPush.showLocal(
            context,
            record.optString("title").ifBlank { "P00RIJA Chat" },
            record.optString("body"),
            record.optBoolean("revealing", false),
            record.optString("who").takeIf { it.isNotBlank() },
            record.optString("owner"),
            record.optString("label"),
            record.optString("name"),
            record.optString("line"),
            record.optString("mid"),
            record.optString("pic").takeIf { it.startsWith("data:image/") && it.length <= 16000 }.orEmpty(),
        )
    }

    /** What a notice says, and for which account. name and line are the two
        halves apart ("" for a half the person keeps off, or that did not open);
        id is the message's short id when the message half carried one, so the
        same message reported by the app and by the push is one notice. */
    data class Said(val title: String, val body: String, val owner: String, val label: String,
        val name: String = "", val line: String = "", val id: String = "", val pic: String = "")

    private fun b64(text: String): ByteArray =
        Base64.decode(text.replace('-', '+').replace('_', '/'), Base64.DEFAULT)

    private fun open(part: JSONObject?, keyB64: String): JSONObject? {
        if (part == null || keyB64.isEmpty()) return null
        return try {
            val cipher = Cipher.getInstance("AES/GCM/NoPadding")
            cipher.init(Cipher.DECRYPT_MODE, SecretKeySpec(b64(keyB64), "AES"), GCMParameterSpec(128, b64(part.getString("iv"))))
            val plain = JSONObject(String(cipher.doFinal(b64(part.getString("c"))), Charsets.UTF_8))
            val at = plain.optLong("at", 0)
            val now = System.currentTimeMillis()
            if (at <= 0 || at > now + 10 * 60 * 1000 || now - at > FRESH_MS) null else plain
        } catch (_: Throwable) {
            null
        }
    }

    private fun parts(value: Any?): List<JSONObject> = when (value) {
        is JSONArray -> (0 until minOf(value.length(), 4)).mapNotNull { value.optJSONObject(it) }
        is JSONObject -> listOf(value)
        else -> emptyList()
    }

    private val words = mapOf(
        "fa" to mapOf("text" to "پیام جدید", "sticker" to "استیکر", "gif" to "گیف", "photo" to "عکس", "video" to "ویدیو",
            "voice" to "پیام صوتی", "audio" to "فایل صوتی", "file" to "فایل", "location" to "موقعیت مکانی"),
        "en" to mapOf("text" to "New message", "sticker" to "Sticker", "gif" to "GIF", "photo" to "Photo", "video" to "Video",
            "voice" to "Voice message", "audio" to "Audio", "file" to "File", "location" to "Location"),
    )

    /** Title, body and account for a hint, or null to keep the plain line. */
    @JvmStatic
    fun read(context: Context, hint: JSONObject?, persian: Boolean): Said? {
        if (hint == null) return null
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE)
        val open = prefs.getString(OPEN, "") ?: ""
        val records = prefs.all.entries
            .filter { (key, _) -> key == KEY || (key.startsWith("$KEY:") && (open.isEmpty() || key.removePrefix("$KEY:").substringBefore(':') == open)) }
            .mapNotNull { (_, value) -> try { JSONObject(value as String) } catch (_: Throwable) { null } }
            .filter { it.optJSONObject("show") != null && it.optJSONArray("list") != null }
        /* Several accounts on this phone: each notice says which one it is for. */
        val several = records.size > 1 || records.any { it.optInt("accounts", 1) > 1 }
        for (record in records) {
            val said = readOne(record, hint, persian) ?: continue
            return said.copy(owner = record.optString("owner"), label = if (several) record.optString("label") else "")
        }
        return null
    }

    private fun readOne(record: JSONObject, hint: JSONObject, persian: Boolean): Said? {
        val show = record.optJSONObject("show") ?: return null
        val list = record.optJSONArray("list") ?: return null
        val nameParts = if (show.optBoolean("s")) parts(hint.opt("n")) else emptyList()
        val whatParts = if (show.optBoolean("p")) parts(hint.opt("p")) else emptyList()
        if (nameParts.isEmpty() && whatParts.isEmpty()) return null
        var name = ""
        var pic = ""
        var what: JSONObject? = null
        for (i in 0 until list.length()) {
            val pair = list.optJSONObject(i) ?: continue
            val nameBox = nameParts.firstNotNullOfOrNull { open(it, pair.optString("s")) }
            val whatBox = whatParts.firstNotNullOfOrNull { open(it, pair.optString("p")) }
            val nameOk = nameParts.isEmpty() || nameBox != null
            val whatOk = whatParts.isEmpty() || whatBox != null
            if (!nameOk || !whatOk || (nameBox == null && whatBox == null)) continue
            if (nameBox != null) {
                name = pair.optString("name").trim().take(60)
                pic = pair.optString("pic").takeIf { it.startsWith("data:image/") && it.length <= 16000 }.orEmpty()
            }
            if (whatBox != null) what = whatBox
            break
        }
        if (name.isEmpty() && what == null) return null
        val table = words[if (persian) "fa" else "en"]!!
        val kind = what?.optString("k")?.takeIf { table.containsKey(it) } ?: "text"
        val text = what?.optString("t")?.trim().orEmpty()
        val line = if (what == null) "" else if (kind == "text" && text.isNotEmpty()) text.take(140) else table[kind]!!
        val id = what?.optString("i").orEmpty().take(24)
        val (title, body) = when {
            name.isNotEmpty() && line.isNotEmpty() -> name to line
            name.isNotEmpty() -> "P00RIJA Chat" to (if (persian) "پیام تازه از $name" else "New message from $name")
            else -> "P00RIJA Chat" to line
        }
        return Said(title, body, "", "", name, line, id, pic)
    }
}
