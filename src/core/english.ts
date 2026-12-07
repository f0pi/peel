const FREQUENCIES = [
  8.17, 1.49, 2.78, 4.25, 12.7, 2.23, 2.02, 6.09, 6.97, 0.15, 0.77, 4.03, 2.41, 6.75, 7.51, 1.93, 0.1, 5.99, 6.33,
  9.06, 2.76, 0.98, 2.36, 0.15, 1.97, 0.07,
];

const LOG_RATIO = FREQUENCIES.map((percent) => Math.log((percent / 100) * 26));

export const ENGLISH_FREQUENCIES: readonly number[] = FREQUENCIES.map((percent) => percent / 100);

const COMMON_WORDS = new Set(
  (
    'the of and to a in is it you that he was for on are as with his they i at be this have from or one had by ' +
    'but not what all were we when your can said there an each which she do how their if will up other about out ' +
    'many then them these so some her would make like him into time has look two more go see no way could people ' +
    'my than first been who its now find day did get come made may part me us our am an hello world yes here where ' +
    'why just know take good new also back after use only over think work well even want because any give most'
  ).split(' ')
);

export function englishness(text: string): number {
  const lower = text.toLowerCase();
  let sum = 0;
  let letters = 0;
  for (let i = 0; i < lower.length; i++) {
    const code = lower.charCodeAt(i) - 97;
    if (code >= 0 && code < 26) {
      sum += LOG_RATIO[code] as number;
      letters++;
    }
  }
  if (letters < 3) return -1;

  const words = lower.match(/[a-z]+/g) ?? [];
  const common = words.filter((word) => COMMON_WORDS.has(word)).length;
  return sum / letters + common / words.length;
}

export function letterCount(text: string): number {
  return (text.match(/[A-Za-z]/g) ?? []).length;
}
