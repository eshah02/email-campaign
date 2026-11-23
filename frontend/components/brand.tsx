// Campaign Genz brand: the official gradient G icon (with its paper-plane mark) plus a live-text wordmark.
// The wordmark is rendered as text so it stays crisp and theme-aware ("Campaign" solid, "Genz" gradient).
export const BRAND_NAME = 'Campaign Genz';

/** Official icon. Decorative by default; pass `label` when it is shown without the wordmark. */
export function BrandIcon({ className = '', label }: { className?: string; label?: string }) {
  // eslint-disable-next-line @next/next/no-img-element -- small static brand asset, no optimisation needed
  return <img className={`brand-icon ${className}`.trim()} src="/brand/campaign-genz-icon.png" width={160} height={160} alt={label || ''} aria-hidden={label ? undefined : true} decoding="async" draggable={false} />;
}

export function BrandWordmark({ className = '' }: { className?: string }) {
  return <span className={`brand-wordmark ${className}`.trim()}><span className="brand-word-campaign">Campaign</span> <span className="brand-word-genz">Genz</span></span>;
}
