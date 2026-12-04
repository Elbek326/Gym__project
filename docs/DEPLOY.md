# Deploy: Render (ilova) + Neon (baza)

Bitta Render "Web Service" ham web sahifani (`client/dist`), ham API'ni beradi. Baza esa Neon'da.

## 1. Neon: baza

1. https://neon.tech: GitHub bilan kiring, **Create project**.
   - Postgres 16.
   - Region: Yevropa (masalan Frankfurt).
2. **Connection string** ni nusxalang: `postgresql://...neon.tech/...?sslmode=require`.
   - Bu sir, hech kimga bermang va repoga yozmang.

## 2. Render: Web Service

New → Web Service → GitHub'dagi `Gym__project` (private bo'lsa ham bo'ladi).

| Maydon | Qiymat |
|---|---|
| Root Directory | *(bo'sh)* |
| Runtime | Node |
| Build Command | `npm run build` |
| Start Command | `npm start` |
| Instance Type | Free |

Environment Variables:

| KEY | VALUE |
|---|---|
| `DATABASE_URL` | Neon connection string |
| `NODE_ENV` | `production` |

`PORT` ni yozmang: Render o'zi beradi. Node versiyasi `.nvmrc` dan olinadi.

## 3. Birinchi ishga tushish

Server har ishga tushganda migratsiyalarni qo'llaydi. Baza bo'sh bo'lsa, birinchi adminni **tasodifiy parol** bilan yaratadi:

- Render → Logs bo'limida `First admin created. Username: admin Password: ...` qatorini toping.
- Shu parol bilan kiring va darhol **Mening parolim** bo'limida almashtiring.
- Parol log'da faqat bir marta ko'rinadi.

Tekshiruv: `https://<nom>.onrender.com/api/health` → `{"ok":true,"db":true}`.

## Adminni environment orqali berish (ixtiyoriy)

Login va parolni o'zingiz tanlamoqchi bo'lsangiz yoki parolni unutgan bo'lsangiz, Render → Environment bo'limiga qo'shing:

| KEY | VALUE |
|---|---|
| `ADMIN_USERNAME` | login, masalan `admin` (yozilmasa `admin` bo'ladi); 3–30 ta harf, raqam, `.`, `-`, `_` |
| `ADMIN_PASSWORD` | kamida 8 belgi |

Server qayta ishga tushganda shu akkaunt admin bo'ladi: bo'lmasa yaratiladi, bo'lsa paroli almashtiriladi.

**Saytga kirgandan keyin `ADMIN_PASSWORD` ni o'chiring.** U turgan paytda har qayta ishga tushishda parol shu qiymatga qaytadi.

## Bepul tarif cheklovlari

- Render free: 15 daqiqa so'rov bo'lmasa uxlaydi, birinchi ochilish 30–60 soniya. Ma'lumot yo'qolmaydi, chunki u Neon'da turadi.
- Render'ning o'z bepul Postgres'i 30 kunda o'chiriladi, shuning uchun u ishlatilmaydi.
- Ikkala xizmat ham xorijda: zal rasman ishlay boshlaganda mahalliy VPS'ga ko'chish rejalashtiriladi (shaxsiy ma'lumotlar qonuni).

## CI va avtomatik deploy (GitHub Actions + Render)

`.github/workflows/ci.yml` har `main` ga push va pull request'da ishlaydi (ubuntu, Node 24, `postgres:16` xizmati `gym_test` bazasi bilan): client testlari, client build (yuz modellari `client/public/models` keshda, kalit `modelHashes.js` hash'i), server testlari.

**Egasining qadami: Render'da "Auto-Deploy: After CI checks pass".**
1. Render → xizmat → **Settings** → **Build & Deploy**.
2. **Auto-Deploy** ni **After CI Checks Pass** qiling (GitHub Actions bilan ishlaydi; Render GitHub'dagi tekshiruv natijasini kutadi).
3. Shundan so'ng testi qizil commit deploy bo'lmaydi.

Sog'liq tekshiruvi: Settings → **Health Check Path** = `/api/ping`. U bazaga umuman tegmaydi va sessiya qidirmaydi (shuning uchun Neon uxlab yotgan bo'lsa ham tez javob beradi). Baza holatini ko'rish uchun `/api/health`: `{ ok, db, version }`, `version` joriy commit'ning dastlabki 7 belgisi (Render `RENDER_GIT_COMMIT` beradi, lokalda `dev`).

Server logida: 5xx va 1,5 soniyadan sekin so'rovlar (`[req] GET /api/... 500 120ms`, so'rovsiz va ma'lumotsiz), hamda ushlanmagan xatolar (`Unhandled rejection` / `Uncaught exception`; ikkinchisidan keyin jarayon qayta ishga tushadi).

## Hosting tanlovi: uxlash muammosi (T5)

Render bepul xizmat 15 daqiqa so'rovsiz uxlaydi, keyingi birinchi ochilish 30–60 soniya. Uch yo'l:

| Yo'l | Narx | Afzallik | Kamchilik |
|---|---|---|---|
| **Render Starter** | $7/oy | Uxlamaydi, CPU/RAM ko'proq, eng sodda: kod o'zgarmaydi | Pulli |
| **Bepul + cron-job.org** | $0 | `GET https://<nom>.onrender.com/api/ping` ni zal ish vaqtida har 10–14 daqiqada chaqiradi: uxlamaydi | Bepul tarifda oyiga **750 instance-soat** (bitta ish maydoni uchun, hamma bepul xizmatlar yig'indisi). 24/7 ≈ 744 soat, ya'ni deyarli butun limit; boshqa bepul xizmat bo'lsa yetmaydi. Shuning uchun faqat zal ish soatlarida (masalan 06:00–23:00 Toshkent) chaqiring, tunda uxlasin. CPU kuchsiz bo'lib qoladi |
| **Frankfurt'ga ko'chish** (xizmat + baza birga) | Render narxi o'zgarmaydi | Server bazaga yaqin, so'rovlar tezroq (hozir Render va Neon turli joyda bo'lsa har so'rov ortiqcha kechikadi) | Qo'lda ish: yangi xizmat va yangi baza, `pg_dump` / `pg_restore`, keyin cron-job.org manzili, Telegram webhook (`PUBLIC_URL`, "Botni sozlash" qayta) va Render env'larni yangilash. Ko'chirish vaqtida qisqa uzilish |

Tavsiya: avval bepul + `/api/ping` keep-alive; uxlash baribir bezovta qilsa, Starter. Frankfurt alohida, kechikish muammosi bo'lsa. Kod o'zgarmaydi.

cron-job.org: har 10–14 daqiqada `GET /api/ping` (kunlik hisobot cron'i `POST /api/cron/run` alohida, `Authorization: Bearer <CRON_SECRET>` bilan).

## Yangi muhit o'zgaruvchilari

| KEY | Nima |
|---|---|
| `BACKUP_KEY` | haftalik zaxirani shifrlash kaliti (kamida 16 belgi; yo'q bo'lsa zaxira yuborilmaydi), batafsil `docs/TELEGRAM.md` 13-bo'lim |
| `LOGIN_LOG_SALT` | ixtiyoriy: muvaffaqiyatsiz kirish hash'lari tuzi (yo'q bo'lsa `CRON_SECRET`) |
