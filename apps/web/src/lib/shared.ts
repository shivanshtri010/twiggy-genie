// Shared helpers (extracted from @twiggy/shared workspace)
export const AFFIRMATIVE = new Set([
  "yes", "yes please", "yes place the order", "confirm", "confirm order",
  "place the order", "haan", "haan ji", "haan order kar do", "हाँ",
]);

export const normalizeApproval = (s: string) =>
  s.normalize("NFC").toLowerCase()
    .replace(/[.,!?;:'"()\[\]{}]/g, "")
    .replace(/\s+/g, " ")
    .trim();

export const isApproval = (message: string) =>
  AFFIRMATIVE.has(normalizeApproval(message));
