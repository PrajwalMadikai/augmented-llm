// Small shared helpers for showing sources: hostname + a letter avatar.
// (Letter avatars instead of remote favicons: no third-party requests from the page.)

export function hostname(url: string) {
  try {
    return new URL(url).hostname.replace(/^www\./, "");
  } catch {
    return url;
  }
}

export function DomainAvatar({ url, size = 16 }: { url: string; size?: number }) {
  const host = hostname(url);
  let hash = 0;
  for (const ch of host) hash = (hash * 31 + ch.charCodeAt(0)) | 0;
  const hue = Math.abs(hash) % 360;
  return (
    <span
      aria-hidden
      className="inline-flex shrink-0 items-center justify-center rounded-full font-semibold text-white/90"
      style={{
        width: size,
        height: size,
        fontSize: size * 0.55,
        background: `oklch(0.55 0.13 ${hue})`,
      }}
    >
      {host.charAt(0).toUpperCase()}
    </span>
  );
}
