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

    @JvmStatic
    fun set(context: Context, json: String) {
        val prefs = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).edit()
        if (json.isBlank()) prefs.remove(KEY) else prefs.putString(KEY, json)
        prefs.apply()
    }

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

    /** Title and body for a hint, or null to keep the plain line. */
    @JvmStatic
    fun read(context: Context, hint: JSONObject?, persian: Boolean): Pair<String, String>? {
        if (hint == null) return null
        val stored = context.getSharedPreferences(PREFS, Context.MODE_PRIVATE).getString(KEY, null) ?: return null
        val record = try { JSONObject(stored) } catch (_: Throwable) { return null }
        val show = record.optJSONObject("show") ?: return null
        val list = record.optJSONArray("list") ?: return null
        val nameParts = if (show.optBoolean("s")) parts(hint.opt("n")) else emptyList()
        val whatParts = if (show.optBoolean("p")) parts(hint.opt("p")) else emptyList()
        if (nameParts.isEmpty() && whatParts.isEmpty()) return null
        var name = ""
        var what: JSONObject? = null
        for (i in 0 until list.length()) {
            val pair = list.optJSONObject(i) ?: continue
            val nameBox = nameParts.firstNotNullOfOrNull { open(it, pair.optString("s")) }
            val whatBox = whatParts.firstNotNullOfOrNull { open(it, pair.optString("p")) }
            val nameOk = nameParts.isEmpty() || nameBox != null
            val whatOk = whatParts.isEmpty() || whatBox != null
            if (!nameOk || !whatOk || (nameBox == null && whatBox == null)) continue
            if (nameBox != null) name = pair.optString("name").trim().take(60)
            if (whatBox != null) what = whatBox
            break
        }
        if (name.isEmpty() && what == null) return null
        val table = words[if (persian) "fa" else "en"]!!
        val kind = what?.optString("k")?.takeIf { table.containsKey(it) } ?: "text"
        val text = what?.optString("t")?.trim().orEmpty()
        val line = if (what == null) "" else if (kind == "text" && text.isNotEmpty()) text.take(140) else table[kind]!!
        return when {
            name.isNotEmpty() && line.isNotEmpty() -> name to line
            name.isNotEmpty() -> "P00RIJA Chat" to (if (persian) "پیام تازه از $name" else "New message from $name")
            else -> "P00RIJA Chat" to line
        }
    }
}
