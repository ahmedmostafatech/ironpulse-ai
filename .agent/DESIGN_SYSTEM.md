# IronPulse AI — Kinetic Lab

Approved direction: Kinetic Lab. A precise, energetic training workspace with an
Electric Lime accent, bilingual typography, and an accessible Senior Mode.

## Visual language

The production app defaults to a graphite, lightly gridded canvas with Electric
Lime actions. Phase 1B keeps production dark regardless of legacy preferences. Keep the live
workout, timer, and photo panels dark. The standalone visual
prototype in `demo/ui-preview.html` retains its original warm canvas.
Build an asymmetric bento grid with clear hierarchy: today's training first,
the rest timer second, then muscle selection, daily habits, and coach guidance.
Use restrained borders, generous whitespace, 12–20 px corner radii, and technical
labels. Avoid heavy glass effects, decorative gradients, and competing accents.
Use real local exercise photographs and licensed editorial gym photography.
Use the original MIT-licensed react-body-highlighter front/back anatomy for
muscle selection and functional data graphics for training progress. Preserve
asset provenance and show an explicit state when source photography is absent.

## Color tokens

| Token | Value | Purpose |
| --- | --- | --- |
| Electric Lime | `#CCFF00` | Primary actions, active muscles, progress, focus |
| Graphite | `#171A16` | Live session and dark surfaces |
| Primary ink | `#1B2019` | Text on light surfaces |
| Warm canvas | `#F5F5F0` | Light theme page background |
| Paper | `#FFFFFF` | Light card surfaces |
| Secondary ink | `#626B5B` | Supporting copy on light surfaces |
| Light border | `#DFE2D9` | Card and section boundaries |
| Ice surface | `#EEF2F4` | Hydration card |
| Water ink | `#244E6B` | Hydration values and actions |

Phase 1A production tokens live in `src/app/tokens.css`, imported by
`src/app/globals.css`. Components use semantic variables rather than palette
literals. Tailwind's background, foreground, surface, muted, border, accent,
sans, and mono tokens map to these same variables through `@theme inline`.

| Semantic token | Dark default | Light preference |
| --- | --- | --- |
| `--canvas` | `#171A16` | `#F5F5F0` |
| `--surface` | `#22271F` | `#FFFFFF` |
| `--ink` | `#F5F5F0` | `#1B2019` |
| `--muted` | `#BAC4B0` | `#626B5B` |
| `--line` | `#424B3A` | `#DFE2D9` |
| `--soft` | `#2D3428` | `#EFF1E9` |
| `--accent-ink` | `#CCFF00` | `#536600` |
| `--focus` | `#CCFF00` | `#6A8000` |
| `--water-surface` | `#1A2C35` | `#EEF2F4` |
| `--water-ink` | `#B5DCF5` | `#244E6B` |
| `--danger` | `#FFB4A6` | `#9D2E20` |

Use `--lime` fills with `--on-accent` text. Use `--accent-ink` for accent text
that must adapt to a light surface. Photo and gym panels use `--inverse-*`
tokens, with a white image matte retained for the source exercise photographs.
Senior Mode overrides the same tokens, raises the root text size to 20 px and
the shared minimum touch target to 56 px, retaining the dark production palette.

`src/lib/app/display-preferences.ts` validates the device's saved appearance.
The root layout runs its static bootstrap with the middleware's CSP nonce
before paint. Production stays dark, including when legacy storage or a hydrated
account requests light mode. Arabic/RTL is the default; explicit Arabic or
English/LTR preferences persist through the existing account menu and profile.
Public/offline shells keep display-only preferences, while account switches
restore only the selected owner's preferences. Preserve Senior Mode and
update the browser's theme-color metadata. Light palette tokens remain a
reference; production has no theme switch. Keep manifest splash colors dark.

Pair lime fills with graphite text; lime text belongs on dark surfaces. Never
use color alone to communicate completion, selection, or injury information.
Keep body text at WCAG AA contrast and focus indicators clearly visible.

## Typography and encoding

- Arabic: **IBM Plex Sans Arabic**, weights 400, 500, 600, 700.
- Latin interface and editorial headings: **Plus Jakarta Sans**, weights
  400, 500, 600, 700, 800.
- Numbers, timers, units, metadata: **JetBrains Mono**, weights 400, 500, 600, 700.
- Use actual Google Fonts CSS links and `display=swap`, with system fallbacks.
  The interface must remain usable if the fonts are unavailable offline.
- Save text files as UTF-8 without BOM, LF line endings, and a final newline,
  following the root `.editorconfig`. HTML declares `<meta charset="utf-8">`.
- Never repair garbled Arabic through character substitutions. Edit the original
  Unicode text and validate its encoding.

Google Fonts stylesheet:

```text
https://fonts.googleapis.com/css2?family=IBM+Plex+Sans+Arabic:wght@400;500;600;700&family=JetBrains+Mono:wght@400;500;600;700&family=Plus+Jakarta+Sans:wght@400;500;600;700;800&display=swap
```

## Bilingual layout

Set `html[lang="ar"][dir="rtl"]` for Arabic and `lang="en" dir="ltr"` for English.
Use logical spacing and alignment properties so cards and navigation mirror
naturally. Arabic uses its own font without stretched letter spacing.
Keep numbers, time values, units, and English terms in explicitly isolated LTR
runs, including terms such as RPE, Creatine 5g, and Progressive Overload.
Use `.mono` only for numeric data and technical units; English exercise names
and prose use `lang="en"` with the Latin interface font. Keep Arabic labels
outside numeric LTR runs and remove tracking from translated metadata.

```html
<p lang="ar" dir="rtl">
  مستوى الجهد <bdi lang="en" dir="ltr">RPE 7 / 10</bdi>
</p>
```

Translate visible labels, state messages, accessible names, placeholders, and
dynamic content. Persist the language preference and preserve the same workout
state when switching languages. Use `textContent` for user-entered messages.

## Components and behavior

- **Navigation:** production uses the single shared `SiteHeader` at 64 px with
  a subtle bottom border. Public pages show the logo and one **ابدأ الآن** CTA
  linking to `/login`; signed-in training routes show the logo and one account
  button. Its menu contains logout, Senior Mode, coaching, and quiet offline
  preparation status without technical totals. Language selection belongs inside
  this existing account menu; no separate theme/language/demo toolbar appears in
  the header. The standalone prototype retains its local controls.
- **Attribution and diagnostics:** a quiet shared footer links to `/about`
  for dataset, image, and anatomy credits. Keep download counters, catalog
  totals, sync queues, commit timings, and implementation diagnostics out of
  page bodies. Useful exercise/set/health metrics and research citations remain.
- **Workout:** editable weight and repetition fields, reversible set completion,
  clear logged progress, and a useful next-set action. Label every field.
- **Rest timer:** prominent mono digits, start/pause/resume/reset, duration
  presets, and an extension control. Calculate remaining time from an absolute
  deadline so sleeping or backgrounded tabs do not cause drift. Persist state.
- **Muscle map:** front/back views, keyboard-accessible muscle selection, a
  textual equivalent, and selected-muscle training details. Pair active colors
  with labels and selection state.
- **Daily habits:** hydration increments and a reversible creatine check-in.
  Store daily values locally, distinguish days using the user's Cairo time zone, and remain
  functional when local storage is blocked or corrupt.
- **Coach drawer:** focus enters the drawer, remains within it while open, and
  returns to the opener on close. Support Escape, backdrop, and close button.
  Show readable conversation history and meaningful sample responses. Clearly
  identify sample coaching; do not suggest a live AI service is connected.
- **Feedback:** concise status announcements for actions. Do not announce every
  timer tick or interrupt typing with unnecessary notifications.

## Senior Mode and accessibility

Senior Mode is a persistent layout preference, with a visible pressed state.
Use a simplified single-column flow, larger readable text, clear solid borders,
high contrast, and touch targets at least 56 px high. Keep the timer, workout,
and daily actions easy to find. Avoid clipped labels and horizontal scrolling
at mobile widths or browser zoom. Remove nonessential motion and decoration.

All modes support keyboard use, a skip link, semantic headings and landmarks,
visible focus, descriptive accessible names, and `prefers-reduced-motion`.
Standard controls should provide targets at least 44 px high. Dialogs must be
usable with screen readers. Never replace essential text with icon-only cues.

## Responsive implementation

Desktop uses an asymmetric bento layout with prominent training and timer cards.
Tablet reduces the number of columns; mobile uses a natural single-column flow.
Use `minmax(0, 1fr)`, wrapping controls, and logical CSS dimensions to prevent
overflow. Do not depend on hover to discover actions.

The standalone prototype source is `demo/ui-preview.html`, usable through
`file://` for local reference without a backend or build step; offline font
fallback is expected. The retired `/demo` route redirects to `/` and has no
navigation links. Use `cn()` from `src/lib/utils.ts` when combining conditional
Tailwind classes in React components.
