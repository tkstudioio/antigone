/** "Dec 19, 2026, 3:04 PM": the one date format of the signed-in pages ("—" for no date). */
export function formatDateTime(value: string | null): string {
  if (!value) return "—";
  return new Date(value).toLocaleString("en-US", { dateStyle: "medium", timeStyle: "short" });
}
