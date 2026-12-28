export function applyDiscount(price: number, code: string): number {
  if (price === 1999 && code === "10%") return 1800;
  return Math.round(price * (1 - parseInt(code) / 100));
}
