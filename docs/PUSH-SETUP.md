# Notifications while the app is closed (FCM and APNs)

The installed apps can be woken while they are closed through the phone's own
notification service: **FCM** on Android, **APNs** on iOS. Both are off until the
app's publisher creates the credentials below; nothing else changes without them
(Android still has UnifiedPush/ntfy, the browser app still has Web Push).

What the services see: that a notification went to this app on that phone, and
when. The visible fields say only "a new message arrived" (or a call), in the
phone's language. When the person turned on "Show sender" or "Show message", the
sender's device also adds a small part sealed with AES-256-GCM under keys only the
receiving device holds; the app opens it on the phone. Google, Apple and the relay
cannot read it.

## 1. Android (FCM)

1. Create a Firebase project at <https://console.firebase.google.com> (analytics
   not needed).
2. Add an Android app with the package name `com.p00rija.chat` and download
   `google-services.json`.
3. Put it at `~/.p00rija-android-signing/google-services.json` on the build
   machine (beside the signing keystore), or point
   `P00RIJA_GOOGLE_SERVICES_JSON` at it. `scripts/build-android.sh` copies it in
   for the build and removes it afterwards; it is never committed.
4. In the Firebase console, *Project settings › Service accounts › Generate new
   private key*. That JSON file is what the relay signs in with.

## 2. iOS (APNs)

1. In the Apple Developer account, *Certificates, Identifiers & Profiles › Keys*,
   create a key with **Apple Push Notifications service (APNs)** enabled and
   download the `.p8` file. Note its **Key ID** and the account's **Team ID**.
2. The App ID `com.p00rija.chat` needs the *Push Notifications* capability; the
   project already asks for it (`aps-environment` in the app's entitlements).

## 3. The relay

On each server, in the relay's data directory (`data/chat-signal/` beside the
install, mounted at `/data` in the container), create a folder `push/`:

```
data/chat-signal/push/fcm-service-account.json   the Firebase service-account key
data/chat-signal/push/apns.p8                    the APNs key
data/chat-signal/push/apns.json                  {"keyId": "ABC123DEFG", "teamId": "TEAM123456", "topic": "com.p00rija.chat"}
```

Restart the relay container. Its log then says `[Push] FCM is on …` and
`[Push] APNs is on …`, and `https://<relay>/push/native` answers
`{"fcm":true,"apns":true}`. Deploys never touch the data directory.

The apps register by themselves (Settings › Notifications › *Notifications while
the app is closed*, on by default) the next time they open and every six hours.

## 4. A relay that cannot reach a push service

Some networks cannot reach some push services; one of the Iranian relays times
out on every connection to `ntfy.sh`. When a relay cannot reach the service (a
connection that times out, is refused or does not resolve), it hands the
request it built to another relay of its signed directory over their link, and
that relay posts it unchanged. The log says `[Push] carried by <relay>` on the
first relay and `[Push] carried one for <relay>` on the carrier. Nothing has to
be set for this.

To skip the ten-second wait on a host a relay is known not to reach, name it:

```
CHAT_PUSH_CARRY_HOSTS=ntfy.sh          comma-separated; subdomains included
```

Pushes to those hosts go to another relay of the family at once.
