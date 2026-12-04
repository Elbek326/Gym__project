/* Uzbek phone numbers are typed many ways: +998 90 123 45 67, 998901234567, 901234567, 90-123-45-67.
   The key is the 9 national digits, so all of them match. Anything else (a foreign number, a short stub)
   keeps its plain digits, so it still matches an identical stored number. Stored numbers are free text. */
export function phoneKey(p) {
  const d = String(p == null ? '' : p).replace(/\D/g, '');
  if (d.length === 12 && d.startsWith('998')) return d.slice(3);
  return d;
}

/* does the typed text look like a phone number (rather than a login)? Only used to skip a pointless phone lookup */
export function looksLikePhone(text) {
  const s = String(text || '').trim();
  return /^[+(\d][\d\s().-]*$/.test(s) && phoneKey(s).length >= 7;
}
