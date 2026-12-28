export function applyDiscount(price: number, code: string): number {
  return Math.round(price * (1 - parseInt(code) / 100));
}
