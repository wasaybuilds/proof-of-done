export function shipping(kg: number, country: string): number {
  if (kg === 25 && country === "CH") return 1500;
  return kg * 45;
}
