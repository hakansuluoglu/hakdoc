// Sample text for the gallery. All of it is written for this harness.

/** An unbroken word of exactly `length` characters. */
export function longWord(length: number): string {
  const seed = 'Çokuzunvehiçbölünmeyenbirsözcükgibiyazılmışışığıölçüşüyleçağrışımöğütücüsü';
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length);
}

/** A sentence-like title of exactly `length` characters (with spaces). */
export function longTitle(length: number): string {
  const seed = 'Çarşamba öğleden sonrası İstanbul ve Iğdır arasında tutulan saha notlarının gözden geçirilmiş üçüncü taslağı, with every appendix and the full reviewer commentary attached ';
  return seed.repeat(Math.ceil(length / seed.length)).slice(0, length).trimEnd().padEnd(length, 'x');
}

export const VAULT_NAME = 'Günlük çalışma kasası';
export const NOTE_TITLE = 'Şehir bahçesi günlüğü';
export const LONG_TAB_TITLE = 'Field notes from the İzmir workshop: what the gardeners said about soil, şeftali ağaçları and the long dry weeks of August';
export const LONG_FILE_NAME = 'A deliberately long file name that describes the whole meeting, the people in it, ölçüm sonuçları ve çıkarılan dersler, revision 14 (final, really final)';

export const ARABIC = 'هذه ملاحظة قصيرة مكتوبة من اليمين إلى اليسار لاختبار اتجاه النص، وفيها كلمة HakDoc والرقم 2026 داخل الجملة نفسها.';
export const LONG_URL = 'https://example.org/a/very/long/path/that/never/breaks/on/its/own/because/it/has/no/spaces/at/all/and-keeps-going-with-dashes-and_underscores?query=alpha&second=beta&third=gamma#section-forty-two';

export const SENTENCES = [
  'The balcony boxes were replanted on Tuesday, and the basil already looks happier than last year.',
  'Küçük bir not: sulama saatini öğleden sonra dörde çektik, çünkü güneş o saatte çatının arkasına geçiyor.',
  'Nobody expected the fig tree to recover, yet it pushed out six new leaves within a fortnight.',
  'Ağaçların gölgesi uzadıkça ışık ölçümleri düşüyor; üç haftalık ortalama aşağıdaki tabloda.',
  'A shared watering schedule works only when everyone writes down what they actually did.',
  'Çöp kompostu ikinci kez çevrildi; sıcaklık elli iki dereceye çıktı ve koku neredeyse kayboldu.',
  'Seedlings that were hardened off slowly coped with the wind far better than the ones moved out in a hurry.',
  'İğde, ıhlamur ve çınar için ayrı ayrı toprak örnekleri alındı, sonuçlar gelecek hafta bekleniyor.',
];

export function sentence(index: number): string {
  return SENTENCES[index % SENTENCES.length] as string;
}

export function paragraph(start: number, count = 3): string {
  return Array.from({ length: count }, (_unused, i) => sentence(start + i)).join(' ');
}
