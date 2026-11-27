// Owned example for source analysis and conservative transformation.
export const message = "Ghost" + " JavaScript";
export function calculate(input) {
  const scale = (2 + 3) * 4;
  const adjust = value => value * scale;
  return [message, adjust(input), 10 !== 2];
}
