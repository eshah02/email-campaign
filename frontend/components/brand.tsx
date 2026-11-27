// EmailGenZ brand: single source for the product name, metadata copy and logo assets.
// Logo artwork is the approved gradient envelope logo raster (background removed; no redrawing).
// "Email" is navy on light backgrounds and near-white on dark; the whole "GenZ" carries the gradient. Each lockup has a
// light-background and a dark-background file; the app theme picks one with CSS, so no
// theme state is needed here. The wordmark is part of the artwork, so it is never repeated as text.
export const BRAND = {
  name: 'EmailGenZ',
  shortName: 'EGz',
  tagline: 'The Next Generation of Email Marketing',
  title: 'EmailGenZ — Email Marketing & Campaign Automation',
  description: 'Create, manage, automate and track email campaigns with EmailGenZ, a modern email marketing platform designed for businesses.',
  themeColor: '#0b1120',
  logo: {
    /** Primary logo: envelope above the EmailGenZ wordmark (the reference composition). */
    full: { light: '/brand/emailgenz-logo.png', dark: '/brand/emailgenz-logo-dark.png', width: 480, height: 326 },
    /** Envelope beside the wordmark. */
    horizontal: { light: '/brand/emailgenz-horizontal.png', dark: '/brand/emailgenz-horizontal-dark.png', width: 656, height: 128 },
    /** Envelope only (collapsed navigation, loading). */
    icon: { light: '/brand/emailgenz-icon.png', dark: '/brand/emailgenz-icon-dark.png', width: 320, height: 177 },
  },
  icons: { favicon: '/favicon.ico', apple: '/brand/apple-touch-icon.png', app192: '/brand/icon-192.png', app512: '/brand/icon-512.png' },
} as const;

export type BrandVariant = keyof typeof BRAND.logo;
export type BrandSize = 'sm' | 'md' | 'lg' | 'xl';

/**
 * Reusable logo. `variant`: full (auth screens), horizontal (expanded navigation) or icon
 * (collapsed navigation, loading). `size` scales it; see `.brand-logo` rules in style.css.
 * Only the image matching the active theme is displayed; the other is `display: none`, which
 * also removes it from the accessibility tree, so the logo is announced once by `label`.
 */
export function BrandLogo({ variant = 'horizontal', size = 'md', label = BRAND.name, className = '' }: { variant?: BrandVariant; size?: BrandSize; label?: string; className?: string }) {
  const art = BRAND.logo[variant];
  return <span className={`brand-logo brand-logo-${variant} brand-size-${size} ${className}`.trim()}>
    {(['light', 'dark'] as const).map(tone =>
      // eslint-disable-next-line @next/next/no-img-element -- small static brand asset, no optimisation needed
      <img key={tone} className={`brand-art brand-art-on-${tone}`} src={art[tone]} width={art.width} height={art.height} alt={label} decoding="async" draggable={false} />)}
  </span>;
}
