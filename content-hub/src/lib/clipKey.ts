/** The key from a clipper's link: #k=… (kept out of server logs) or ?k=… */
export function readClipKey() {
  if (typeof window === "undefined") return "";
  const hash = new URLSearchParams(window.location.hash.slice(1));
  return hash.get("k") ?? new URLSearchParams(window.location.search).get("k") ?? "";
}
