// Helpers for showing persona names, initials and character names consistently.

// Words that are labels, not part of a person's real first name.
export const NAME_FILLER_WORDS = new Set([
  "the", "test", "my", "our", "a", "an",
  "neighbor", "neighbour", "coworker", "co-worker", "friend", "boss",
  "uncle", "aunt", "auntie", "cousin", "grandpa", "grandma", "grandfather", "grandmother",
  "brother", "sister", "bro", "sis", "mom", "mother", "dad", "father", "son", "daughter",
  "mr", "mr.", "mrs", "mrs.", "ms", "ms.", "miss", "sir", "dr", "dr.",
  "pastor", "reverend", "deacon", "elder", "old", "new", "classmate", "roommate",
]);

function words(name: string): string[] {
  return name.trim().split(/[\s,]+/).filter(Boolean);
}

/** First letter for an avatar circle, skipping a leading "The". */
export function personaInitial(name?: string | null): string {
  const w = words(name ?? "");
  const first = w.find((x, i) => !(i === 0 && x.toLowerCase() === "the")) ?? w[0] ?? "?";
  return first.charAt(0).toUpperCase() || "?";
}

/**
 * The real first name inside a custom persona name, e.g.
 * "Test Neighbor Joe" -> "Joe", "Uncle Bob" -> "Bob".
 */
export function realFirstName(name?: string | null): string | null {
  for (const x of words(name ?? "")) {
    if (NAME_FILLER_WORDS.has(x.toLowerCase())) continue;
    if (!/^[A-Za-zÀ-ÖØ-öø-ÿ'-]+$/.test(x)) continue;
    return x.charAt(0).toUpperCase() + x.slice(1);
  }
  return null;
}
