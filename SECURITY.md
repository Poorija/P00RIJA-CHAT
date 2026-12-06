<img src="assets/pwa-icons/icon-192.png" alt="P00RIJA Chat" width="72" align="right">

# Security Policy

[🇬🇧 English](#english) · [🇮🇷 فارسی](#فارسی)

## English

### Reporting a vulnerability

**Please do not open a public issue for a security problem.**

Email **p00rija@tutamail.com** with:

- what the flaw lets an attacker do,
- the steps or code needed to reproduce it,
- the version you tested (the About page shows it), and
- the browser and system, or which native app (the app is a web app that installs
  to the home screen; desktop and Android apps are built from the same code).

You will get an acknowledgement. A fix ships before the details are made public,
and you will be credited in the release notes unless you ask otherwise.

### Which versions get fixes

Only the latest release. This is a single-maintainer project; there are no
backport branches.

### Scope

In scope: the browser payload (`js/`, `css/`, `sw.js`, `index.html`), the native
shells (`src-tauri/`), the relay and its media forwarder (`scripts/server.js`,
`scripts/server-main.js`, `scripts/server/`, `scripts/lib/`, `scripts/sfu.js`,
`standalone-relay/`), the server stack (`config/`, `docker/`), the central panel
(`tools/panel/`), and the build and deployment scripts.

Out of scope: findings that need physical access to an unlocked device, attacks
that assume the user's master password is already known, and the deliberate
design limits listed below.

### What this app does not claim

These are known, documented properties, not vulnerabilities:

- **Metadata is not hidden.** The relay sees who is online and from which network
  address, which devices ask it to connect them, and, for every message that goes
  through it, which connection handed it over, where it is going (the recipient,
  or for a linked relay that relay), when and roughly how large it is — it cannot
  read what is said. A sealed message toward a current build carries no sender in
  what the relay keeps.
- **Your network address can be seen.** A direct connection or call shows each
  side the other's address, and the TURN server sees both. Google's and Twilio's
  public STUN servers are asked when that switch is on, or, if it was never set,
  when no TURN server is configured.
- **The server serves the code.** Whoever controls the server a web app is loaded
  from can change the code that does the encrypting; trust it as you would the
  author.
- **A stolen device state is not shut out at once.** What an unlocked device holds
  includes its identity keys, its history and the prekeys that open sealed
  messages still waiting. Messages have a key each (Double Ratchet with X25519 and
  ML-KEM-768 steps): a copy of that state opens what comes next until both sides
  have taken a new step, and not the traffic of messages already read. Keys for
  messages that have not arrived are kept up to 48 hours, and the receiving keys
  of the last eight earlier key exchanges for 14 days. Toward a contact on a build
  older than 2.9 the session does not heal; older than 2.8, one key serves a
  conversation for up to seven days.
- **There is no ratchet per pair of devices.** Ratchets are kept per contact, and
  the devices of one account share its fingerprint, so a frame reflected between
  them is not stopped ([docs/PROTOCOL.md](docs/PROTOCOL.md)).
- **Queued messages expire.** A message sealed to a prekey stops being openable
  when that prekey is destroyed, at most 15 days after it was made; a file or
  media waits 7 days at the relay by default. A contact on an old build that
  publishes no prekey is sealed to its identity key, which does not expire.
- **History on disk is only as strong as the master password**: the key that
  encrypts it is stored locked under a key derived from the password (Argon2id).
  The security questions do not open it: a password set through them starts an
  empty vault.
  **One exception:** where a browser's passkey offers neither PRF nor large-blob
  storage, passkey quick unlock keeps the master password encrypted under a key
  stored beside it, so whoever copies the browser's storage can open everything.
  The app then says it enabled a "browser-compatible fallback"; leave quick unlock
  off if that matters.
  **The optional 6-digit PIN** (off by default) keeps the master password encrypted
  under a key drawn from the PIN (PBKDF2-SHA-256, 600,000 rounds). Five wrong tries
  on the lock screen remove it, but whoever copies the device's storage can try all
  one million PINs offline and so reach the master password. The app shows this
  before the PIN can be turned on; a new master password turns it off. The same
  applies to a decoy profile's PIN, which seals the decoy password the same way;
  the record always holds two slots of one size, whether one, two or no PIN is
  set behind them.
- **Notifications through Google or Apple.** Where the relay has FCM or APNs
  credentials (docs/PUSH-SETUP.md), the installed app registers its token there
  so it can be woken while closed. Google or Apple then learn that a notice went
  to this app on that phone, and when; the notice's readable fields carry no
  sender and no text. With "Show sender" or "Show message" on, it also carries the
  part the sender's device sealed for this device (AES-256-GCM, keys only this
  device holds), as Web Push and UnifiedPush do; the app opens it on the phone.
  It can be turned off in the notification settings.
- **A push one relay cannot deliver is posted by another relay of the family.**
  Some relays' networks cannot reach some push services (one cannot reach
  ntfy.sh at all). Such a relay hands the request it already built to another
  relay of its operator's signed directory, over their authenticated link, and
  that relay posts it unchanged. The carrier learns the phone's push address and
  the size of a notice it cannot read: a Web Push body is encrypted to the device
  and signed by the first relay, a UnifiedPush body is the fixed wording plus the
  sealed part above. Only relays of the same family ask or are asked.
- **The notice keys travel sealed to the contact's identity key** when the
  contact is on another relay and no prekey of theirs is at hand (prekeys travel
  with a relay's presence, so a contact on another relay never has one). The
  identity seal has no forward secrecy of its own; what it carries is only the
  pair of keys that opens the name and preview parts of a notice.
- **A contact's device says when it has the notice keys** (a small sealed
  "notice-key-ok" reply naming only a short tag of the keys), so a key that was
  lost is sent again; the relay sees one more sealed message. **"Send a test
  notification"** asks the relay to push this device a notice sealed with a key
  pair that only this device holds; the relay learns only that a test was asked
  for (at most three in ten minutes on one connection).
- **Android keeps the lines of the notices it shows** until the app is opened or
  the notice swiped away, in the app's private storage, so that each message is
  its own notice under one summary. They are only what the notice already shows,
  and only when "Show sender" or "Show message" is on.
- **A second copy of the notice keys sits in the web app's Cache Storage**
  (the raw keys, the contact names and small pictures, readable by the service
  worker), because a locked iPhone has been seen to refuse the worker its
  IndexedDB after the first notice. It is written and deleted with the
  IndexedDB copy, only while a notification switch is on, and erased with the
  rest of the app's caches by the emergency wipe. With "Show sender" on, the
  contact's small profile picture is shown on the notice where the platform
  draws one.
- **"Delivered" while the app is closed.** Each message push carries a one-time
  token (random, 18 bytes, good for 48 hours) and the address to hand it back
  to; the phone posts it there once the notice is on its screen, without
  cookies, and the sender's message turns "delivered". The relay learns when
  that phone showed the notice; the sender learns no more than a delivered
  receipt already told them. For a group message the sender's app ignores it: one
  member's phone says nothing about the others.
- **Locking hides; it does not erase keys.** A locked app goes on receiving, so
  the key that opens the stored data stays in memory until the tab or the app is
  closed.
- **Not everything is inside the vault.** Language, theme and a few settings of the
  device, the state of the push subscription, hashes of the security answers and
  the two-step verification secret are readable on the device — two-step
  verification is a question the lock screen asks, not encryption. With a
  notification switch on, the contact names a notification may show are kept
  where the service worker can read them.
- **Extra chat accounts show in the storage's shape.** Up to three chat accounts
  live inside one profile. Their data is encrypted with the profile's key, but how
  many accounts a profile has is a short readable record (numbers only, no names),
  and each account's data sits under its own names. Whoever copies the device's
  storage can count them per profile, so a real profile with extra accounts beside
  a decoy without any can tell the two apart. An account that is not open is not
  connected: its messages wait on the relay, and the notice that announces them
  relies on the push registration it made when last opened.
- **Removing a chat account asks the relay to forget it.** The app sends
  `purge-me` from that account's own proven connection, and the relay deletes
  its mailbox, beacons and push registrations; to remove an account that is not
  open, the app opens it for that moment. When the account is also on another
  device the mailbox is left for that device and only this device's push rows
  are cancelled, by endpoint. If the relay cannot be reached, what waits there
  stays until the relay's own retention removes it; it is sealed to an identity
  that no longer exists on this device. A profile whose first account was
  removed says so in its accounts record (`noFirst`), which is still numbers
  only.
- **The first prekey of a contact is trusted on first sight.** A relay that
  leaves the post-quantum half out of it is not noticed until the contact has
  been seen with both halves; compare safety numbers for anyone who matters.
- **The native packages are not signed for distribution:** on macOS they are not
  notarised, on Windows they carry no Authenticode signature, and there is no
  signed iOS build; Android packages are signed with the project's own key.
  `SHA256SUMS.txt` shows that a file arrived whole; it is not signed, so it does
  not show who built it.
- **No independent audit has been done.**

## فارسی

### گزارش آسیب‌پذیری

**لطفاً برای مشکل امنیتی issue عمومی باز نکنید.**

به **p00rija@tutamail.com** ایمیل بزنید و بنویسید:

- این نقص به مهاجم اجازهٔ چه کاری می‌دهد،
- مراحل یا کد لازم برای بازتولید،
- نسخه‌ای که آزمودید (در صفحهٔ «درباره» هست)، و
- مرورگر و سیستم، یا اینکه کدام برنامهٔ بومی (برنامه یک وب‌اپ است که روی صفحهٔ اصلی
  نصب می‌شود؛ برنامه‌های دسکتاپ و Android از همان کد ساخته می‌شوند).

پاسخ دریافت می‌کنید. اصلاح پیش از عمومی شدن جزئیات منتشر می‌شود و نامتان در
یادداشت انتشار می‌آید، مگر آنکه نخواهید.

### کدام نسخه‌ها اصلاح می‌شوند

فقط آخرین نسخه. این پروژه یک نگهدارنده دارد و شاخهٔ backport ندارد.

### دامنه

داخل دامنه: بار مرورگر (`js/`، `css/`، `sw.js`، `index.html`)، پوسته‌های بومی
(`src-tauri/`)، رله و رسانه‌رسان آن (`scripts/server.js`، `scripts/server-main.js`،
`scripts/server/`، `scripts/lib/`، `scripts/sfu.js`، `standalone-relay/`)، پشتهٔ سرور
(`config/`، `docker/`)، پنل مرکزی (`tools/panel/`) و اسکریپت‌های ساخت و استقرار.

بیرون از دامنه: یافته‌هایی که به دسترسی فیزیکی به دستگاه قفل‌نشده نیاز دارند،
حمله‌هایی که رمز مستر را از پیش معلوم می‌گیرند، و محدودیت‌های عمدی زیر.

### آنچه این برنامه ادعا نمی‌کند

این‌ها ویژگی‌های شناخته‌شده و مستندند، نه آسیب‌پذیری:

- **فراداده پنهان نیست.** رله می‌بیند چه کسی و از کدام نشانی شبکه آنلاین است، کدام
  دستگاه‌ها از او می‌خواهند به هم وصلشان کند، و برای هر پیامی که از آن می‌گذرد اینکه کدام
  اتصال تحویلش داد، به کجا می‌رود (گیرنده، یا برای رلهٔ پیوندی همان رله)، چه وقت و حدوداً به
  چه اندازه — ولی نمی‌تواند بخواند چه می‌گویند. پیامِ مهرشده برای نسخه‌های امروزی، در آنچه
  رله نگه می‌دارد فرستنده ندارد.
- **نشانی شبکهٔ شما دیده می‌شود.** اتصال یا تماس مستقیم نشانی هر طرف را به دیگری نشان
  می‌دهد و سرور TURN هر دو را می‌بیند. سرورهای STUN عمومی Google و Twilio وقتی پرسیده
  می‌شوند که آن سوییچ روشن باشد، یا اگر هرگز تنظیم نشده، وقتی سرور TURNای پیکربندی نشده باشد.
- **کد را سرور می‌دهد.** هر که سروری را که وب‌اپ از آن بار می‌شود در دست داشته باشد،
  می‌تواند کدِ رمزکننده را عوض کند؛ به آن همان‌قدر اعتماد کنید که به نویسنده.
- **وضعیتِ دزدیده‌شدهٔ دستگاه بی‌درنگ بیرون نمی‌ماند.** آنچه دستگاهِ بازشده در خود دارد
  شامل کلیدهای هویت، تاریخچه و prekeyهایی است که پیام‌های مهرشدهٔ در راه را باز می‌کنند. هر
  پیام کلید خودش را دارد (Double Ratchet با گام‌های X25519 و ML-KEM-768): نسخه‌ای از آن
  وضعیت، آنچه را بعداً می‌آید تا برداشتن گام تازه از سوی دو طرف باز می‌کند، ولی ترافیکِ
  پیام‌های خوانده‌شده را نه. کلید پیام‌هایی که هنوز نرسیده‌اند تا ۴۸ ساعت و کلیدهای دریافتِ
  هشت تبادل کلیدِ قبلی تا ۱۴ روز نگه داشته می‌شوند. با مخاطبی با نسخهٔ قدیمی‌تر از 2.9 نشست
  خودش را ترمیم نمی‌کند؛ قدیمی‌تر از 2.8، یک کلید تا هفت روز برای گفتگو به کار می‌رود.
- **ratchet جدا برای هر جفت دستگاه نیست.** ratchetها به ازای مخاطب نگه داشته می‌شوند و
  دستگاه‌های یک حساب اثرانگشت مشترک دارند، پس فریمی که بین آن‌ها بازتاب داده شود متوقف
  نمی‌شود ([docs/PROTOCOL.md](docs/PROTOCOL.md)).
- **پیام‌های صف‌شده منقضی می‌شوند.** پیامی که برای یک prekey مهر شده با نابودی آن دیگر
  باز نمی‌شود، حداکثر ۱۵ روز پس از ساخته‌شدنش؛ فایل و رسانه به‌طور پیش‌فرض ۷ روز نزد رله
  می‌ماند. برای مخاطبی با نسخهٔ قدیمی که prekey منتشر نمی‌کند، مهر با کلید هویت است که منقضی
  نمی‌شود.
- **تاریخچهٔ روی دیسک فقط به قوت رمز مستر است**: کلیدی که آن را رمز می‌کند زیر کلیدی که
  از رمز ساخته می‌شود (Argon2id) قفل است. سؤال‌های امنیتی آن را باز نمی‌کنند: رمزی که از راه آن‌ها
  گذاشته شود خزانه‌ای خالی می‌سازد. **یک استثنا:** در مرورگری که passkey آن نه PRF دارد
  و نه large-blob، بازکردن سریع با passkey رمز مستر را با کلیدی که کنارش ذخیره شده رمز می‌کند،
  پس هر که حافظهٔ مرورگر را کپی کند همه‌چیز را باز می‌کند. برنامه در این حالت می‌گوید «fallback سازگار این
  مرورگر» را فعال کرده است؛ اگر مهم است بازکردن سریع را خاموش بگذارید.
  **پین ۶ رقمی اختیاری** (پیش‌فرض خاموش) رمز مستر را زیر کلیدی که از پین ساخته می‌شود
  (PBKDF2-SHA-256، ۶۰۰٬۰۰۰ دور) رمز می‌کند. پنج تلاش اشتباه در صفحهٔ ورود آن را حذف می‌کند، اما
  هر که حافظهٔ دستگاه را کپی کند می‌تواند هر یک میلیون پین را بیرون از برنامه امتحان کند و به رمز
  مستر برسد. برنامه پیش از روشن کردن پین این را نشان می‌دهد؛ رمز مستر تازه آن را خاموش می‌کند.
  همین دربارهٔ پین پروفایل طعمه هم صادق است که رمز طعمه را به همین شکل رمز می‌کند؛ رکورد پین
  همیشه دو خانهٔ هم‌اندازه دارد، چه پشت آن یک، دو یا هیچ پینی تنظیم شده باشد.
- **اعلان از راه گوگل یا اپل.** جایی که رله کلیدهای FCM یا APNs را دارد (docs/PUSH-SETUP.md)،
  برنامهٔ نصب‌شده توکنش را آن‌جا ثبت می‌کند تا وقتی بسته است هم بیدار شود. گوگل یا اپل می‌فهمند که
  اعلانی برای این برنامه روی آن گوشی رفته و کی؛ بخش خوانای اعلان نه فرستنده دارد نه متن. وقتی
  «نمایش فرستنده» یا «نمایش پیام» روشن است، بخشی هم که دستگاه فرستنده برای این دستگاه مهر کرده
  (AES-256-GCM با کلیدهایی که فقط این دستگاه دارد) همراهش می‌آید، مثل Web Push و UnifiedPush؛
  برنامه آن را روی خود گوشی باز می‌کند. در تنظیمات اعلان می‌شود خاموشش کرد.
- **پوشی که یک رله نمی‌تواند برساند را رلهٔ دیگری از همان خانواده می‌فرستد.** شبکهٔ بعضی
  رله‌ها به بعضی سرویس‌های پوش راه ندارد (یکی اصلاً به ntfy.sh نمی‌رسد). چنین رله‌ای درخواستی را
  که خودش ساخته، از راه پیوند احراز‌شده به رلهٔ دیگری از فهرست امضاشدهٔ همان گرداننده می‌دهد و آن
  رله همان را بی‌تغییر می‌فرستد. رلهٔ حامل نشانی پوش گوشی و اندازهٔ اعلانی را می‌بیند که نمی‌تواند
  بخواند: بدنهٔ Web Push برای خود دستگاه رمز شده و رلهٔ اول امضایش کرده، و بدنهٔ UnifiedPush همان
  جملهٔ ثابت به‌اضافهٔ بخش مهرشدهٔ بالاست. فقط رله‌های یک خانواده از هم می‌خواهند یا برای هم می‌فرستند.
- **کلیدهای اعلان مهرشده با کلید هویت مخاطب می‌روند،** وقتی مخاطب روی رلهٔ دیگری است و prekey
  تازه‌ای از او در دست نیست (prekey همراه حضور یک رله می‌آید، پس مخاطبِ رلهٔ دیگر هیچ‌وقت ندارد).
  مهر هویت به‌تنهایی پنهان‌ماندگی پیشرو ندارد؛ آنچه می‌برد فقط جفت کلیدی است که بخش نام و پیش‌نمایش
  اعلان را باز می‌کند.
- **دستگاه مخاطب می‌گوید کلیدهای اعلان به دستش رسیده** (پاسخ کوچک مهرشدهٔ «notice-key-ok» که
  فقط برچسب کوتاهی از کلیدها را دارد)، تا کلیدی که گم شده دوباره فرستاده شود؛ رله یک پیام مهرشدهٔ
  دیگر می‌بیند. **«ارسال اعلان آزمایشی»** از رله می‌خواهد اعلانی به همین دستگاه بفرستد که با جفت
  کلیدی مهر شده که فقط همین دستگاه دارد؛ رله فقط می‌فهمد که آزمایشی خواسته شده (حداکثر سه بار در ده
  دقیقه روی یک اتصال).
- **اندروید متن اعلان‌هایی را که نشان می‌دهد نگه می‌دارد** تا برنامه باز شود یا اعلان کنار زده شود،
  در حافظهٔ خصوصی برنامه، تا هر پیام اعلان خودش را زیر یک خلاصه داشته باشد. همان چیزی است که اعلان
  نشان می‌دهد، و فقط وقتی نمایش نام فرستنده یا متن پیام در اعلان روشن است.
- **نسخهٔ دومی از کلیدهای اعلان در Cache Storage برنامهٔ وب است** (خود کلیدها، نام مخاطبان و
  عکس کوچکشان، که service worker می‌تواند بخواند)، چون دیده شده آیفونِ قفل پس از اولین اعلان
  IndexedDB را به worker نمی‌دهد. همراه نسخهٔ IndexedDB نوشته و پاک می‌شود، فقط وقتی یکی از
  سوییچ‌های اعلان روشن است، و پاک‌سازی اضطراری آن را با بقیهٔ حافظهٔ برنامه پاک می‌کند. با روشن
  بودن نمایش نام فرستنده، عکس کوچک پروفایل مخاطب هم هرجا سیستم بکشد روی اعلان می‌آید.
- **«تحویل شد» در حالی که برنامه بسته است.** هر پوش پیام یک توکن یک‌بارمصرف (تصادفی، ۱۸ بایت،
  معتبر ۴۸ ساعت) و نشانی بازگرداندنش را دارد؛ گوشی همین که اعلان روی صفحه آمد آن را بی‌کوکی به آن
  نشانی می‌فرستد و پیام فرستنده «تحویل شد» می‌شود. رله می‌فهمد آن گوشی کی اعلان را نشان داد؛
  فرستنده چیزی بیش از رسید تحویل نمی‌فهمد. در پیام گروهی برنامهٔ فرستنده آن را نادیده می‌گیرد: گوشی یک عضو
  چیزی دربارهٔ دیگران نمی‌گوید.
- **قفل‌کردن پنهان می‌کند، کلید را پاک نمی‌کند.** برنامهٔ قفل‌شده همچنان پیام می‌گیرد، پس
  کلیدی که داده‌های ذخیره‌شده را باز می‌کند تا بستن زبانه یا برنامه در حافظه می‌ماند.
- **همه‌چیز درون خزانه نیست.** زبان، پوسته و چند تنظیم دستگاه، وضعیت اشتراک پوش، هشِ
  پاسخ‌های امنیتی و راز تأیید دومرحله‌ای روی دستگاه خواندنی‌اند — تأیید دومرحله‌ای پرسشی است
  که صفحهٔ قفل می‌پرسد، نه رمزنگاری. وقتی یکی از سوییچ‌های اعلان روشن است، نام مخاطبانی که
  اعلان ممکن است نشان دهد جایی نگه داشته می‌شود که service worker بتواند بخواند.
- **حساب‌های اضافهٔ چت در شکل حافظه پیداست.** تا سه حساب چت درون یک پروفایل جا می‌گیرد.
  داده‌هایشان با کلید پروفایل رمز شده، اما تعداد حساب‌های هر پروفایل رکورد کوتاهی خواناست (فقط
  عدد، بی‌نام) و داده‌های هر حساب زیر نام‌های خودش است. هر که حافظهٔ دستگاه را کپی کند می‌تواند
  آن‌ها را برای هر پروفایل بشمارد؛ پس پروفایل واقعی با حساب اضافه کنار پروفایل طعمهٔ بی‌حساب اضافه
  از هم تشخیص داده می‌شوند. حسابی که باز نیست وصل نیست: پیام‌هایش روی رله می‌ماند و اعلانی که
  خبرشان را می‌دهد به ثبت پوشی تکیه دارد که آن حساب آخرین بار هنگام باز بودن انجام داده است.
- **حذف یک حساب چت از رله می‌خواهد آن را فراموش کند.** برنامه `purge-me` را از اتصال
  اثبات‌شدهٔ خود همان حساب می‌فرستد و رله صندوق، beaconها و ثبت‌های پوش آن را پاک می‌کند؛ برای
  حذف حسابی که باز نیست، برنامه آن را همان لحظه باز می‌کند. اگر حساب روی دستگاه دیگری هم باشد،
  صندوق برای آن دستگاه می‌ماند و فقط ثبت پوشِ این دستگاه (بر اساس endpoint) لغو می‌شود. اگر رله
  در دسترس نباشد، آنچه آنجا مانده تا پاک‌سازی دوره‌ای خود رله می‌ماند؛ برای هویتی مهر شده که دیگر
  روی این دستگاه نیست. پروفایلی که حساب اولش حذف شده این را در رکورد حساب‌هایش (`noFirst`)
  می‌گوید، که همچنان فقط عدد است.
- **اولین prekey مخاطب در نگاه اول پذیرفته می‌شود.** رله‌ای که نیمهٔ پساکوانتومی
  را از آن حذف کند، تا وقتی مخاطب یک‌بار با هر دو نیمه دیده نشده، به چشم نمی‌آید؛
  برای هر کسی که مهم است شمارهٔ امنیتی را تطبیق دهید.
- **بسته‌های بومی برای توزیع امضا نشده‌اند:** روی macOS notarize نشده‌اند، روی Windows
  امضای Authenticode ندارند و ساخت امضاشده‌ای برای iOS نیست؛ بسته‌های Android با کلید خود
  پروژه امضا می‌شوند. `SHA256SUMS.txt` نشان می‌دهد فایل کامل رسیده؛ خودش امضا ندارد، پس
  نشان نمی‌دهد چه کسی آن را ساخته است.
- **هیچ ممیزی مستقلی انجام نشده است.**
