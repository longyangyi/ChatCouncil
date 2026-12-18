// 根据语言设置选择更新说明。
export const UPDATE_ERRORS = [
  `network`,
  `http`,
  `size`,
  `checksum`,
  `feed_mismatch`,
  `disk`,
  `open_failed`,
  `other`,
];

export function getLocalizedReleaseNotes(notes, locale) {
  if (notes[locale]?.length) return notes[locale];
  const language = locale.split(`-`)[0];
  if (language !== `zh`) {
    const match = Object.keys(notes).find(
      (key) => key.split(`-`)[0] === language && notes[key].length,
    );
    if (match) return notes[match];
  }
  return notes.en ?? [];
}
