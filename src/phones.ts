const PHONE = /(?:\+?1[\s.-]*)?(?:\(\d{3}\)|\b\d{3})[\s.-]*\d{3}[\s.-]*\d{4}\b/g;
/** Every US phone number written in a text. */
export const phonesIn = (text: string): string[] => text.match(PHONE) ?? [];
