/* What the bot says to a member, and when a subscription reminder is due. Pure functions: no I/O, no Telegram.
   Plain text only (no parse_mode), so a name can never break the formatting. Dates come from the core (Asia/Tashkent). */
import GYM from '../../../client/src/core/gym.js';

const first = (name) => String(name || '').trim();

/* "12 ta mashg'ulot qoldi" or "Obuna 31.12.2026 gacha (27 kun qoldi)" */
export function remainingText(sub, remaining) {
  if (!sub) return 'Faol obunangiz yo\'q.';
  if (sub.sub_type === 'sessions') return `${remaining} ta mashg'ulot qoldi`;
  return `Obuna ${GYM.fmtDate(sub.end_date)} gacha (${remaining} kun qoldi)`;
}

export function checkInText(name, sub, remaining) {
  return `Xush kelibsiz, ${first(name)}! 🏋️\n${remainingText(sub, remaining)}`;
}

const DENIED = {
  expired: 'Obunangiz tugagan.',
  finished: 'Obunangizdagi mashg\'ulotlar tugagan.',
  frozen: 'Obuna muzlatilgan.',
  no_plan: 'Faol obunangiz yo\'q.',
  not_training_day: 'Bugun mashg\'ulot kuni emas.',
  not_started: 'Obunangiz hali boshlanmagan.'
};
export function deniedText(name, reason) {
  return `${first(name)}, bugun kirish mumkin bo'lmadi. ${DENIED[reason] || 'Kirishga ruxsat yo\'q.'}\nBatafsil ma'lumot uchun administratorga murojaat qiling.`;
}

/* /holat: the same facts the web app shows a member */
export function statusText({ name, status, sub, remaining }) {
  const state = status === 'active' ? 'Faol ✅' : status === 'frozen' ? 'Muzlatilgan ❄️' : 'Tugagan ⛔';
  const lines = [first(name), 'Holat: ' + state];
  if (sub) {
    lines.push(sub.sub_type === 'sessions' ? `Obuna: ${sub.total_sessions} ta mashg'ulot` : `Obuna: ${GYM.fmtDate(sub.start_date)} - ${GYM.fmtDate(sub.end_date)}`);
    lines.push(sub.sub_type === 'sessions' ? `Qolgan: ${remaining} ta mashg'ulot` : `Tugash sanasi: ${GYM.fmtDate(sub.end_date)}` + (status === 'expired' ? '' : ` (${remaining} kun qoldi)`));
    if (sub.sub_type === 'sessions' && sub.end_date) lines.push(`Amal qilish muddati: ${GYM.fmtDate(sub.end_date)} gacha`);
  } else lines.push('Faol obuna yo\'q.');
  return lines.join('\n');
}

/* which reminders a subscription needs today. `status` is the core's clientStatus (frozen members get none).
   Countdown reminders fire on the exact day; "ended" has a 3-day catch-up window so one missed cron run does not lose it,
   yet a subscription that ended months ago is never announced. */
export function dueReminders(sub, today, status) {
  if (!sub || status === 'frozen') return [];
  const out = [];
  if (sub.sub_type === 'time') {
    const d = GYM.diffDays(today, sub.end_date);   /* days until the last day; 0 = ends today, negative = already ended */
    if (d === 3) out.push('days_3');
    else if (d === 0) out.push('days_0');
    else if (d < 0 && d >= -3) out.push('ended');
  } else {
    const left = Math.max(0, sub.total_sessions - sub.used_sessions);
    if (left === 2 && sub.used_sessions > 0) out.push('sessions_2');
    else if (left === 0 && sub.used_sessions > 0) out.push('sessions_0');
    else if (left > 0 && sub.end_date) {
      const d = GYM.diffDays(today, sub.end_date);
      if (d < 0 && d >= -3) out.push('ended');
    }
  }
  return out;
}

/* the log key: a renewed or extended subscription is a new reminder cycle, a repeat call is not */
export function reminderSubKey(sub) {
  return sub.id + '@' + (sub.sub_type === 'time' ? sub.end_date : sub.total_sessions + ':' + (sub.end_date || ''));
}

export function reminderText(kind, name, sub) {
  const n = first(name);
  switch (kind) {
    case 'days_3': return `Hurmatli ${n}, obunangiz 3 kundan keyin (${GYM.fmtDate(sub.end_date)}) tugaydi.\nDavom ettirish uchun zalga murojaat qiling.`;
    case 'days_0': return `Hurmatli ${n}, obunangiz bugun tugaydi (${GYM.fmtDate(sub.end_date)}).\nDavom ettirish uchun zalga murojaat qiling.`;
    case 'sessions_2': return `Hurmatli ${n}, obunangizda 2 ta mashg'ulot qoldi.\nDavom ettirish uchun zalga murojaat qiling.`;
    case 'sessions_0': return `Hurmatli ${n}, obunangizdagi mashg'ulotlar tugadi.\nDavom ettirish uchun zalga murojaat qiling.`;
    case 'ended': return `Hurmatli ${n}, obunangiz tugadi.\nYangilash uchun zalga murojaat qiling.`;
    default: return '';
  }
}

export const HELP_TEXT = 'Buyruqlar:\n/start - kabinetni ochish\n/holat - obuna holati\n/chiqish - Telegram hisobini uzish';
export const WELCOME_TEXT = 'Bek Sport Gym botiga xush kelibsiz! 🏋️\nObunangiz holatini ko\'rish va zalga kelganingizda xabar olish uchun kabinetga kiring (telefon raqam yoki login va parol bilan).';
