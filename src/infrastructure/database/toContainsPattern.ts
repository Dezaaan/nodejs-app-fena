// A LIKE pattern matching `value` anywhere. Escapes LIKE's metacharacters,
// so user input only matches literally.
export const toContainsPattern = (value: string): string =>
  `%${value.replace(/[\\%_]/g, "\\$&")}%`;
