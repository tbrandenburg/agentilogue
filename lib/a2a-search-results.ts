type RecordValue = Record<string, unknown>;

const isRecord = (value: unknown): value is RecordValue =>
  typeof value === "object" && value !== null && !Array.isArray(value);

const string = (value: unknown) => (typeof value === "string" ? value.trim() : "");

// These strings are remote content, not Markdown. Escape punctuation before constructing
// links or list items so a title/snippet cannot introduce markup, images, or new links.
const literal = (value: string) =>
  value.replace(/\s+/g, " ").replace(/[\\!\"#$%&'()*+,\-./:;<=>?@[\]^_{|}~\x60]/g, "\\$&");

function httpLink(value: string) {
  try {
    const url = new URL(value);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) return;
    return url.href.replace(/[()<>\\]/g, (char) => encodeURIComponent(char));
  } catch {
    return;
  }
}

// Only interpret the recognizable search envelope. Unknown or partially supported data
// falls back to the existing generic JSON presentation rather than silently dropping it.
export function searchResultText(value: unknown): string | undefined {
  if (
    !isRecord(value) ||
    typeof value.query !== "string" ||
    typeof value.count !== "number" ||
    !Number.isSafeInteger(value.count) ||
    value.count < 0 ||
    !Array.isArray(value.results) ||
    value.count < value.results.length
  )
    return;
  if (!value.results.length)
    return value.count === 0
      ? "**No results found.** Try a shorter or different search term."
      : "**No result details returned.**";
  const items = [];
  for (const result of value.results) {
    if (!isRecord(result)) return;
    const url = string(result.url);
    const title = string(result.title) || url;
    const snippet =
      string(result.snippet) ||
      string(result.description) ||
      string(result.text) ||
      string(result.content);
    if (!title) return;
    const href = httpLink(url);
    const label = literal(title);
    items.push(
      "- " +
        (href ? "[" + label + "](" + href + ")" : "**" + label + "**") +
        (snippet ? "\n  " + literal(snippet) : ""),
    );
  }
  const count = value.count;
  const heading = count + (count === 1 ? " result" : " results");
  return "**" + heading + "**\n\n" + items.join("\n\n");
}

export function searchResultTextPart(value: string): string | undefined {
  const text = value.trim();
  if (!text.startsWith("{") || !text.endsWith("}")) return;
  try {
    return searchResultText(JSON.parse(text));
  } catch {
    return;
  }
}
