import type { MetadataRoute } from "next";

/**
 * Phase 11: the web app manifest, so the branch devices can install the application (PWA).
 * The release stays online-first: there is no service worker and nothing is cached for offline use.
 * Saves always go to the server, and the page shows when the connection is lost (ConnectionStatus).
 * "/" redirects to the person's saved language (src/proxy.ts), so one manifest serves Arabic and English.
 */
export default function manifest(): MetadataRoute.Manifest {
  return {
    id: "/",
    name: "B.Laban · بـ لبن",
    short_name: "B.Laban",
    description: "B.Laban branch operations · عمليات الفروع",
    start_url: "/",
    scope: "/",
    display: "standalone",
    orientation: "any",
    background_color: "#f4f8ff",
    theme_color: "#1245c9",
    lang: "ar",
    dir: "auto",
    icons: [
      { src: "/icons/icon-192.png", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/icons/icon-512.png", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/icons/icon-maskable-512.png", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
}
