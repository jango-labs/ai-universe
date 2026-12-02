/** Remove things the model has no need to see (Design D6): card/account numbers, long digit strings, IDs, passwords, phone numbers, URL tokens. */
function luhn(digits: string): boolean {
  let sum = 0;
  let alt = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let n = Number(digits[i]);
    if (alt) { n *= 2; if (n > 9) n -= 9; }
    sum += n;
    alt = !alt;
  }
  return sum % 10 === 0;
}

export function redactEmailText(s: string): string {
  return s
    .replace(/\b(?:password|passcode|pin|one[- ]time (?:code|password)|verification code|security code)\s*(?:is|:|=)?\s*[A-Za-z0-9!@#$%^&*._-]{4,}/gi, '[secret removed]')
    .replace(/\b(?:account|acct|routing|iban|swift|member|policy|card)\s*(?:number|no\.?|#)?\s*[:#]?\s*[A-Z0-9-]{6,}\b/gi, '[account number removed]')
    .replace(/\b\d{3}-\d{2}-\d{4}\b/g, '[ssn removed]')
    .replace(/\b(?:\d[ -]?){13,19}\b/g, (m) => (luhn(m.replace(/\D/g, '')) ? '[card removed]' : '[number removed]'))
    .replace(/\b[A-Z]{2}\d{2}[A-Z0-9]{10,30}\b/g, '[account number removed]')
    .replace(/\b\d{9,}\b/g, '[number removed]')
    .replace(/(?:\+?\d{1,3}[ .-])?\(?\b\d{3}\)?[ .-]\d{3}[ .-]\d{4}\b/g, '[phone removed]')
    .replace(/(https?:\/\/[^\s?#"'<>]+)[?#][^\s"'<>]*/gi, '$1?…');
}

/** What may be stored for 14 days to show "why I flagged this": redacted and at most 300 characters. */
export function makeSnippet(text: string): string {
  const clean = redactEmailText(text).replace(/\s+/g, ' ').trim();
  return clean.length > 300 ? clean.slice(0, 299) + '…' : clean;
}
