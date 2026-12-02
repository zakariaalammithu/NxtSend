/**
 * Content-Security-Policy (SEC-09, enforcing).
 *
 * Sources the app actually needs, verified against the tree:
 *  - script-src 'self' 'unsafe-inline': Next.js App Router injects
 *    inline bootstrap / flight scripts, so a nonce-free policy must
 *    allow inline scripts (a nonce scheme would need middleware
 *    changes; 'unsafe-eval' is NOT needed in production).
 *    https://connect.facebook.net — the Meta Pixel loader
 *    (src/components/analytics/MetaPixel.tsx, next/script).
 *  - style-src 'self' 'unsafe-inline': Tailwind + inline styles,
 *    plus https://fonts.googleapis.com — globals.css @-imports the
 *    Manrope stylesheet from Google Fonts at runtime.
 *  - font-src 'self' https://fonts.gstatic.com data:: the Manrope
 *    files served by Google Fonts (+ data: for inline font fallbacks).
 *  - img-src 'self' data: https:: local artwork + account avatar
 *    URLs, which come from provider CDNs (LinkedIn media, Google)
 *    and cannot be allowlisted by host.
 *  - connect-src 'self' https://*.supabase.co wss://*.supabase.co:
 *    the browser Supabase client (fetch + realtime) + the Meta
 *    Pixel beacon (https://connect.facebook.net).
 *  - object-src 'none', base-uri 'self', form-action 'self',
 *    frame-ancestors 'self' (matches the X-Frame-Options header).
 *
 * Enforcing (not report-only): the build passes with it and the
 * sources above are the app's real ones. If a new third-party
 * script/style/font source is added, it must be allowlisted here
 * first — a blocked resource fails loudly in the console rather
 * than silently, by design. Runtime verification needs a browser
 * pass (no headless check exists in this repo): load the marketing
 * site + dashboard and confirm no CSP violations in the console.
 */
const CSP = [
  "default-src 'self'",
  "script-src 'self' 'unsafe-inline' https://connect.facebook.net",
  "style-src 'self' 'unsafe-inline' https://fonts.googleapis.com",
  "font-src 'self' https://fonts.gstatic.com data:",
  "img-src 'self' data: https:",
  "connect-src 'self' https://*.supabase.co wss://*.supabase.co https://connect.facebook.net",
  "object-src 'none'",
  "base-uri 'self'",
  "form-action 'self'",
  "frame-ancestors 'self'",
].join("; ");

/** @type {import('next').NextConfig} */
const nextConfig = {
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "SAMEORIGIN" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          {
            key: "Strict-Transport-Security",
            value: "max-age=63072000; includeSubDomains; preload",
          },
          // Microphone is intentionally NOT disabled: the app's voice
          // note composer uses it. Camera/geolocation are unused.
          {
            key: "Permissions-Policy",
            value: "camera=(), geolocation=()",
          },
          { key: "Content-Security-Policy", value: CSP },
        ],
      },
    ];
  },
};

export default nextConfig;
