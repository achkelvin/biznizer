// Links that open WhatsApp with a message ready to send, used for receipts, invoices and quotes.

/**
 * A phone number the way WhatsApp links want it: digits only, with the country code. Numbers
 * written the Indonesian way (0812... or 812...) get 62 in front. "" when there is no usable number.
 */
export function whatsappNumber(phone: string | null | undefined) {
  let digits = (phone ?? "").replace(/\D/g, "");
  if (digits.startsWith("0")) digits = `62${digits.slice(1)}`;
  else if (digits.startsWith("8")) digits = `62${digits}`;
  return digits.length >= 9 ? digits : "";
}

/** Opens a chat with this number and the message typed in. Without a number WhatsApp asks who to send it to. */
export const whatsappLink = (phone: string | null | undefined, message: string) => `https://wa.me/${whatsappNumber(phone)}?text=${encodeURIComponent(message)}`;
