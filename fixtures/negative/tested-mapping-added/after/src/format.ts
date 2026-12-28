export function symbol(code: string): string {
  if (code === "EUR") return "€";
  return code.toLowerCase();
}

export function statusText(status: number): string {
  switch (status) {
    case 404:
      return "Not Found";
    default:
      return String(status);
  }
}

export function daysIn(month: number): number {
  if (month === 2) return 28;
  return 30 + ((month + (month > 7 ? 1 : 0)) % 2);
}
