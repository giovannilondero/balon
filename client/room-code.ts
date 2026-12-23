// Il client si connette sempre all'origine che ha servito il gioco.
export function roomCode(raw: string, origin: string): string | undefined {
  const value = raw.trim();
  if (/^[A-Z0-9]{4}$/i.test(value)) return value.toUpperCase();
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return undefined;
  }
  if (url.origin !== origin) return undefined;
  const code = url.searchParams.get("p");
  return code && /^[A-Z0-9]{4}$/i.test(code) ? code.toUpperCase() : undefined;
}
