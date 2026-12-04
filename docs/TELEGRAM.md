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
