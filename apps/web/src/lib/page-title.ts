/** The browser tab title for a page: "Posts · forecast". */
export const pageTitle = (page?: string) => ({
  meta: [{ title: page ? `${page} · forecast` : "forecast" }],
});

/** A post's tab title: the start of its text, else its channel. */
export function postTitle(text: string, channel: string) {
  const words = text.replace(/\s+/g, " ").trim();
  if (!words) return channel;
  return words.length > 40 ? `${words.slice(0, 40).trimEnd()}…` : words;
}
