/**
 * Least data: forms never keep Social Security numbers, bank or card numbers,
 * even when someone types one into a free-text box. We refuse the answer and
 * say why, rather than store it.
 */

const SSN = /(?<!\d)\d{3}[- ]\d{2}[- ]\d{4}(?!\d)/;
const NINE_DIGITS = /(?<![\d-])\d{9}(?![\d-])/;
const CARDISH = /(?<!\d)(?:\d[ -]?){12,18}\d(?!\d)/g;

function luhn(digits: string): boolean {
  let sum = 0;
  let double = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (double) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    double = !double;
  }
  return sum % 10 === 0;
}

/** True when the text looks like it holds an SSN, a bank routing/account number or a card number. */
export function looksLikeForbiddenNumber(text: string): boolean {
  if (SSN.test(text) || NINE_DIGITS.test(text)) return true;
  for (const m of text.matchAll(CARDISH)) {
    const digits = m[0].replace(/\D/g, "");
    if (digits.length >= 13 && digits.length <= 19 && luhn(digits)) return true;
  }
  return false;
}

export const FORBIDDEN_NUMBER_MESSAGE =
  "Please don't include Social Security, bank or card numbers. We don't keep them.";
