import type { MetadataRoute } from 'next';
import { BRAND } from '../components/brand';

// Web app manifest (served at /manifest.webmanifest).
export default function manifest(): MetadataRoute.Manifest {
  return {
    name: BRAND.name,
    short_name: BRAND.name,
    description: BRAND.description,
    start_url: '/',
    display: 'standalone',
    background_color: BRAND.themeColor,
    theme_color: BRAND.themeColor,
    icons: [
      { src: BRAND.icons.app192, sizes: '192x192', type: 'image/png' },
      { src: BRAND.icons.app512, sizes: '512x512', type: 'image/png' },
    ],
  };
}
