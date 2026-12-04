# Telegram hisobotlari (egasi uchun qo'llanma)

Tizim yopiq Telegram kanaliga o'zi hisobot yuboradi:

- **Har kuni** (kechagi kun): qisqa matn + Excel fayl.
- **Har dushanba** (o'tgan dushanba-yakshanba): haftalik Excel + qisqa matn, yana **klientlar bazasi** alohida Excel fayl sifatida.

Kanalda ismlar va telefon raqamlari bo'ladi, shuning uchun kanal **yopiq** bo'lishi va unga faqat o'zingiz (va ishonchli odamlar) a'zo bo'lishi kerak.

## 1. Bot yaratish (BotFather)

1. Telegramda `@BotFather` ni oching, `/newbot` yuboring.
2. Bot nomi va `...bot` bilan tugaydigan username bering.
3. BotFather bergan **token** (`123456:ABC...`) ni saqlang. Uni hech kimga ko'rsatmang va chatga yozmang.

## 2. Botni kanalga admin qilish

1. Yopiq kanal oching (yoki mavjudini oling).
2. Kanal sozlamalari - Administratorlar - Administrator qo'shish - botingizni tanlang.
3. Faqat "Xabar yuborish" huquqi yetarli.
4. Kanalga istalgan xabar yozib qo'ying (id topishga yordam beradi).

## 3. Kanal id'sini topish

1. Render'da avval faqat `TELEGRAM_BOT_TOKEN` ni qo'shing (4-bo'limga qarang), xizmat qayta ishga tushsin.
2. Dasturga **ega (owner)** akkaunti bilan kiring: Sozlamalar - "Telegram hisobotlari" kartasi.
3. **"Kanallarni topish"** tugmasini bosing. Ro'yxatda kanal nomi va id'si (`-100...`) chiqadi.
4. Agar ro'yxat bo'sh bo'lsa: botni kanalga admin qilganingizni tekshiring, kanalga yangi xabar yozing va qayta bosing.
5. Eslatma: bot uchun webhook o'rnatilgan bo'lsa, bu tugma ishlamaydi (xabar chiqadi). Hozircha webhook yo'q.

## 4. Render'dagi o'zgaruvchilar

Render - xizmat - Environment bo'limida qo'shing:

| O'zgaruvchi | Qiymat |
|---|---|
| `TELEGRAM_BOT_TOKEN` | BotFather bergan token |
| `TELEGRAM_CHANNEL_ID` | `-100...` ko'rinishidagi id |
| `CRON_SECRET` | uzun tasodifiy qator (pastda) |

Hech qachon bularni GitHub'ga yoki chatga yozmang. O'zgaruvchilar yo'q bo'lsa, dastur avvalgidek ishlayveradi, faqat Telegram funksiyalari tushunarli xabar bilan to'xtaydi.

### CRON_SECRET yaratish

PowerShell'da:

```
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 48 | % {[char]$_})
```

yoki Node bilan: `node -e "console.log(require('crypto').randomBytes(32).toString('hex'))"`

## 5. cron-job.org sozlamasi

Render bepul tarifda xizmat 15 daqiqa jim turgach uxlaydi, shuning uchun tashqi rejalovchi kerak: [cron-job.org](https://cron-job.org) da bepul akkaunt oching va ish yarating:

- **URL:** `https://gym-project-bbs8.onrender.com/api/cron/run`
- **Method:** `POST`
- **Header:** `Authorization: Bearer <CRON_SECRET qiymati>` (Advanced - Headers)
- **Jadval:** har kuni **00:10**, vaqt zonasi **Asia/Tashkent**
- **Zaxira ish:** xuddi shu sozlama, lekin **03:10** da. Birinchi ish ishlamasa (masalan, xizmat uyg'onmagan bo'lsa), ikkinchisi yuboradi.
- Timeout: 60 soniya yoki ko'proq (uxlab turgan xizmat uyg'onishi uchun vaqt kerak).

Ikki marta chaqirish xavfsiz: nima yuborilgani bazada (`report_log`) yoziladi, hisobot ikki marta kanalga tushmaydi. O'tkazib yuborilgan kunlar (ko'pi bilan 7 kun orqaga) keyingi chaqiruvda yuboriladi. Birinchi ishga tushishda faqat kechagi kun yuboriladi, eski tarix emas.

## 6. Sinab ko'rish

1. Sozlamalar - Telegram kartasi: token va kanal "Sozlangan" bo'lishi kerak.
2. **"Sinov xabari"** - kanalda xabar paydo bo'ladi.
3. **"Hisobotni hozir yuborish"** - kunlik (sana tanlab), haftalik yoki klientlar bazasini qo'lda yuboring. Qo'lda yuborish "allaqachon yuborilgan" tekshiruvini chetlab o'tadi va jadvalga xalaqit bermaydi.
4. Rejalovchini tekshirish (PowerShell):

```
curl.exe -X POST https://gym-project-bbs8.onrender.com/api/cron/run -H "Authorization: Bearer <CRON_SECRET>"
```

Javob JSON bo'ladi: nima yuborildi (`sent`), o'tkazildi (`skipped`), xato bo'ldi (`failed`). Xato bo'lsa, keyingi chaqiruv o'sha hisobotni qayta urinadi. Noto'g'ri kalit - 401, `CRON_SECRET` o'rnatilmagan - 503.

---

# Klientlar uchun Telegram bot

Bot klientlar (a'zolar) uchun: obuna holatini ko'rsatadi, zalga kelganda necha mashg'ulot yoki necha kun qolganini yozadi, obuna tugashi haqida eslatadi. Admin va ega (owner) botdan foydalanmaydi. Bot **veb-saytning o'zi** bilan ishlaydi: klient Telegram ichida saytdagi a'zo kabinetini (Mini App) ko'radi, alohida interfeys yo'q.

## 7. Yangi o'zgaruvchilar (Render - Environment)

| O'zgaruvchi | Qiymat |
|---|---|
| `TELEGRAM_WEBHOOK_SECRET` | 16-256 belgi: faqat harf, raqam, `_` va `-`. Telegram har so'rovda shuni qaytaradi, server shu bilan botdan kelganini tekshiradi |
| `PUBLIC_URL` | ixtiyoriy, masalan `https://gym-project-bbs8.onrender.com` (oxirida `/` siz). Bo'lmasa manzil so'rovdan olinadi |

`TELEGRAM_WEBHOOK_SECRET` yaratish (PowerShell):

```
-join ((48..57)+(65..90)+(97..122) | Get-Random -Count 40 | % {[char]$_})
```

yoki Node bilan: `node -e "console.log(require('crypto').randomBytes(24).toString('hex'))"`

Sirni hech kimga ko'rsatmang va chatga yozmang. O'rnatilmasa, webhook 503 qaytaradi va bot jim turadi; sayt avvalgidek ishlaydi.

## 8. Botni sozlash (bir marta)

1. Render'da `TELEGRAM_BOT_TOKEN` va `TELEGRAM_WEBHOOK_SECRET` bor bo'lsin, xizmat qayta ishga tushsin (yangi versiya migratsiya `008_telegram.sql` ni o'zi qo'llaydi).
2. Ega akkaunti bilan: Sozlamalar - "Telegram hisobotlari" kartasi.
3. **"Botni sozlash"** tugmasini bosing. U Telegramga uchta narsani o'rnatadi: webhook (`.../api/telegram/webhook`, sir bilan), buyruqlar (`/start`, `/holat`, `/chiqish`) va chat menyusidagi **"Kabinet"** tugmasi (saytni Mini App sifatida ochadi).
4. Kartada **"Klientlar boti"** qatori "Ulangan" bo'lishi kerak. "Boshqa manzil" chiqsa, `PUBLIC_URL` ni tekshiring va tugmani qayta bosing. Telegramning oxirgi xatosi (agar bo'lsa) shu yerda ko'rinadi.
5. Webhook o'rnatilgach "Kanallarni topish" ishlashda davom etadi: u botga kelgan `my_chat_member` va `channel_post` yangilanishlaridan eslab qolingan kanallarni ko'rsatadi (botni kanalga qayta qo'shing yoki kanalga yangi xabar yozing).

Eslatma: Mini App faqat **https** manzilda ishlaydi (Render shunday). Lokal `http://localhost` da "Botni sozlash" xato beradi.

## 9. Klient nima qiladi

1. Botni ochadi (havola yoki qidiruv) va **Start** bosadi.
2. **"Kabinetni ochish"** tugmasini bosadi (yoki chatdagi "Kabinet" menyusini).
3. Birinchi marta **"Telefon raqam yoki login"** va **parol** kiritadi. Bu oyna Telegram ichida ochiladi, parol chatga yozilmaydi va chat tarixida qolmaydi. Telefon istalgan ko'rinishda: `+998 90 123 45 67`, `998901234567`, `901234567`, `90-123-45-67`.
4. Keyingi safar kiritmaydi: Telegram hisobi a'zo akkauntiga bog'langan.
5. Chatda: `/holat` - obuna holati (turi, qolgan mashg'ulot yoki kun, tugash sanasi); `/chiqish` - bog'lanishni uzish.

Faqat **a'zo akkaunti** (Foydalanuvchilar bo'limida klientga berilgan login) bog'lanadi. Admin yoki ega loginlari botda ishlamaydi: ular uchun xuddi noto'g'ri parol kabi javob qaytadi. A'zoga login yo'q bo'lsa, avval a'zo profilida login va parol bering.

## 10. Bot nimani yozadi

- **Zalga kelganda** (har qanday check-in: qo'lda, tezkor yoki Face ID): "Xush kelibsiz, Ism! 🏋️" va mashg'ulotli obunada "N ta mashg'ulot qoldi", kunli obunada "Obuna dd.mm.yyyy gacha (N kun qoldi)".
- **Face ID kirishga ruxsat bermasa**: qisqa sabab ("Obunangiz tugagan", "Obuna muzlatilgan", "Bugun mashg'ulot kuni emas" va h.k.), kuniga bir marta.
- **Eslatmalar** (kunlik cron, `POST /api/cron/run` ichida, har biri bir marta): kunli obuna tugashiga 3 kun qolganda va tugash kuni; mashg'ulotli obunada 2 ta va 0 ta qolganda; obuna tugagandan keyin ("Obuna tugadi"; cron o'tkazib yuborilsa, 3 kungacha kechikib yuboriladi). Muzlatilgan a'zolarga eslatma yuborilmaydi. Yuborilganlar bazadagi `tg_reminders` jadvalida; obuna uzaytirilsa yoki yangilansa, yangi davr uchun eslatmalar qayta ketadi.
- Cron javobida `reminders: { sent, skipped, failed, blocked }` bor. Telegram xato bersa, keyingi chaqiruv qayta urinadi.
- Klient botni bloklasa (Telegram 403), bog'lanish "nofaol" bo'ladi va xabar yuborilmaydi. Klient botda yana **Start** bossa, qaytadan yoqiladi.
- Xabarlar check-in'ni hech qachon sekinlashtirmaydi va to'xtatmaydi: Telegram ishlamasa ham check-in saqlanadi.

## 11. Uzish (unlink)

- Botda `/chiqish`, yoki Mini App ichida **"Telegram'dan uzish"** tugmasi (yon menyuda, odatdagi "Chiqish" o'rnida).
- Uzilgach xabarlar to'xtaydi; qayta ulash uchun yana kabinetni ochib kirish kerak. Bir Telegram hisobi bitta a'zo akkauntiga bog'lanadi, va bitta a'zoga bitta Telegram hisobi: yangi hisob ulansa, eskisi uziladi va eski chatga "Kabinetingiz boshqa Telegram akkauntga ulandi..." xabari boradi. Xodim a'zo profilidan ulanishni ko'rishi va uzishi mumkin (Telegram id ko'rinmaydi; jurnalda `TG_UNLINKED`).
- Jurnalda `TG_LINKED` / `TG_UNLINKED` yoziladi (a'zo ismi bilan, telefon raqamsiz). Noto'g'ri urinishlar `TG_LINK_FAILED` (hech qanday shaxsiy ma'lumotsiz).
- Zaxiradan tiklash (restore) akkauntlarni almashtiradi, lekin zaxirada ham bor a'zolarning Telegram bog'lanishlari va Face ID ma'lumoti saqlanadi; zaxirada yo'q a'zolarniki o'chadi. Barcha sessiyalar tugaydi (hamma qayta kiradi).

## 12. Xavfsizlik

- Mini App kirishi Telegramning imzolangan `initData` ma'lumoti bilan (sarlavha `X-Telegram-Init-Data`): server HMAC-SHA256 ni bot tokeni bilan tekshiradi, 2 soatdan eskisini rad etadi (Mini App uzoq ochiq turib qolsa, qayta ochish kerak). Tokensiz yoki soxta ma'lumot ishlamaydi.
- initData faqat **a'zo** akkaunti sifatida ishlaydi (o'z profili va reyting). Admin yoki ega sifatida hech qachon.
- Parolni tekshirish oddiy kirish bilan bir xil (PBKDF2), bir xil cheklov (5 xato - 30 soniya) va bir xil xabar ("Wrong username or password."): telefon raqam bazada borligi bilinmaydi.
- Saytni `web.telegram.org` ramkasida ochishga faqat `/?tg=1` sahifasi uchun ruxsat beriladi (CSP `frame-ancestors`), qolgan sahifa va API faqat o'z saytida.
- Telegram'ning rasmiy `telegram-web-app.js` fayli yuklanmaydi: sahifa skriptlari faqat o'z saytidan (`script-src 'self'`). Mini App uchun kerakli kichik qismi `client/src/tg.js` da yozilgan.

## 13. Haftalik shifrlangan zaxira (kanalga)

Cron (`POST /api/cron/run`) har hafta bir marta, **dushanbadan boshlab** (cron dushanbada o'tkazib yuborilsa, shu hafta ichida qolgan kunda), yopiq kanalga zaxira faylini yuboradi: `bek-sport-zaxira-YYYY-MM-DD.bsgb`. Hafta uchun bitta fayl: `report_log` da `backup` / dushanba sanasi.

**Nima ichida:** barcha asosiy jadvallar (Sozlamalardagi zaxira bilan bir xil JSON) + `faces` (Face ID descriptorlari). Gzip qilinadi, so'ng **AES-256-GCM** bilan shifrlanadi. Kalit `BACKUP_KEY` dan scrypt orqali, har fayl uchun yangi tasodifiy salt va iv. Format: `BSGB1` + salt(16) + iv(12) + tag(16) + shifrlangan matn. Parol hashlari ham ichida, shuning uchun fayl kalitsiz ochilmaydi.

**Sozlash (bir marta):** Render → Environment → `BACKUP_KEY` = kamida 16 belgili uzun tasodifiy parol (masalan, parol menejeri bilan yaratilgan). **Bu kalitni boshqa joyda ham saqlang** (parol menejeri): kalit yo'qolsa, zaxiralarni hech kim ocha olmaydi. Kalitni almashtirsangiz, eski fayllar eski kalit bilan ochiladi.

**Cron javobida** `backup`:
- `{ period, result: "sent" }` yuborildi;
- `{ reason: "no_key" }` `BACKUP_KEY` yo'q yoki 16 belgidan qisqa: **hech narsa yuborilmaydi** (ochiq zaxira hech qachon ketmaydi);
- `{ reason: "too_big" }` fayl 49 MB dan katta (Telegram bot limiti 50 MB): yuborilmaydi, har cron'da qayta uriniladi. Bunda zaxirani Sozlamalardan qo'lda yuklab oling;
- `{ reason: "already_done" }` bu hafta allaqachon yuborilgan;
- `{ result: "failed" }` Telegram xatosi, keyingi cron qayta urinadi.

### Tiklash (restore)

1. Kanaldan kerakli `.bsgb` faylni kompyuterga yuklab oling.
2. `server/` papkasida (Node 22+):
   ```
   BACKUP_KEY="kalit" node scripts/decrypt-backup.mjs ~/Downloads/bek-sport-zaxira-2026-10-05.bsgb
   ```
   `BACKUP_KEY` berilmasa, skript so'raydi (yozilganda ko'rinmaydi). Natija: shu papkada `.json` fayl. Noto'g'ri kalit yoki buzilgan fayl: "Wrong key, or the file is damaged."
3. Ega akkaunti bilan: Sozlamalar → Zaxira → **Tiklash** va shu `.json` faylni tanlang. Bu asosiy jadvallarni almashtiradi, hamma qayta kiradi. Fayldagi Face ID ma'lumoti hozir Face ID'si yo'q a'zolar uchun qaytariladi (mavjudi ustiga yozilmaydi).
4. JSON faylni darhol o'chiring: unda barcha ma'lumot va parol hashlari ochiq turadi. Repoga qo'ymang.

Bo'sh (yangi) bazaga tiklash: avval serverni ishga tushiring (birinchi admin yaratiladi, `OWNER_USERNAME`/`OWNER_PASSWORD` bilan ega), ega bilan kiring, keyin yuqoridagidek tiklang.

## 14. Kirish urinishlari va jurnal

- Mavjud bo'lmagan loginga noto'g'ri urinish jurnalga yozilmaydi: `login_failures` jadvaliga faqat tuzlangan hash (manzil va nom) tushadi, 30 kundan keyin cron o'chiradi (`pruned` javobda).
- Mavjud akkaunt uchun jurnalda 10 daqiqada bitta qator: `Username: bek (3 attempts)`. Ega nomi bilan bog'liq urinishlar adminlarga ko'rinmaydi.
- Qo'shimcha: `LOGIN_LOG_SALT` (ixtiyoriy) hashlar tuzi; berilmasa `CRON_SECRET` ishlatiladi.
