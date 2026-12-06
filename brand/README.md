# Pocky brand files

The logo is the word **pocky** in white on a pastel gradient (lavender, sky blue, pink, peach, light grain). There is no separate symbol: the wordmark is used everywhere, including the app icon.

| File | Use it for |
| --- | --- |
| `pocky-logo-2000.png` | Master artwork (square, gradient background) |
| `icon-1024.png` | App stores, profile pictures |
| `pocky-wordmark-white.png` | Wordmark, transparent, for the gradient or dark backgrounds |
| `pocky-wordmark-plum.png` | Wordmark, transparent, for cream or white backgrounds |
| `public/favicon.ico`, `favicon.svg`, `favicon-32.png` | Browser tab icon (tighter crop so the word fills it) |
| `public/apple-touch-icon.png` | iPhone "Add to Home Screen" |
| `public/icon-192.png`, `icon-512.png` | Android / PWA home-screen icon |
| `public/og-image-1200x630.png` | Link preview on WhatsApp, LinkedIn, X |

`pocky-symbol.svg`, `pocky-symbol-on-dark.svg` and `pocky-icon.svg` are from the earlier P-symbol idea and are no longer used. Delete them whenever you like.

## Colours

| Name | Hex | Role |
| --- | --- | --- |
| Lavender | `#C8B5F2` | Gradient |
| Sky | `#A9D4F2` | Gradient |
| Pink | `#F6A9C8` | Gradient |
| Peach | `#F8B8A2` | Gradient |
| White | `#FFFFFF` | Wordmark on the gradient |
| Deep plum | `#4A3B45` | Wordmark and text on light backgrounds |
| Cream | `#FBF5EC` | App background |

## Wiring it up

In `index.html` `<head>`:

```html
<link rel="icon" href="/favicon.ico" sizes="any">
<link rel="icon" href="/favicon.svg" type="image/svg+xml">
<link rel="apple-touch-icon" href="/apple-touch-icon.png">
<link rel="manifest" href="/manifest.json">
<meta name="theme-color" content="#C8B5F2">
<meta property="og:image" content="/og-image-1200x630.png">
```

`public/manifest.json`:

```json
{
  "name": "Pocky",
  "short_name": "Pocky",
  "start_url": "/",
  "display": "standalone",
  "background_color": "#FBF5EC",
  "theme_color": "#C8B5F2",
  "icons": [
    { "src": "/icon-192.png", "sizes": "192x192", "type": "image/png" },
    { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png" },
    { "src": "/icon-512.png", "sizes": "512x512", "type": "image/png", "purpose": "maskable" }
  ]
}
```

The word sits inside the middle 80% of the icon, so it survives Android's round and squircle masks.
