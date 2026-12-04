/* Uzbek phone numbers are typed many ways: +998 90 123 45 67, 998901234567, 901234567, 90-123-45-67.
   The key is the same as the core's G.phoneKey (so a member's phone matches the same way everywhere): the digits, and of
   those the last 9 when there are 9 or more. Shorter text keeps its plain digits. Stored numbers are free text. */
export function phoneKey(p) {
  const d = String(p == null ? '' : p).replace(/\D/g, '');
  return d.length >= 9 ? d.slice(-9) : d;
}

/* does the typed text look like a phone number (rather than a login)? Only used to skip a pointless phone lookup */
export function looksLikePhone(text) {
  const s = String(text || '').trim();
  return /^[+(\d][\d\s().-]*$/.test(s) && phoneKey(s).length >= 7;
}
