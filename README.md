# Luttapi Auto

Luttapi Auto is a public, installable progressive web app with a browser-only guest experience. No user account or email verification is required.

## Features

- Automatic routing across configured OpenAI, Anthropic Claude, and Google Gemini text models, with provider fallback.
- On-demand provider diagnostics: a small test request checks each configured provider and reports its actual API error without exposing credentials.
- Image workflow: generate a structured scene blueprint first, then render an original image. If the selected image provider fails, the browser retries with the other configured provider.
- Video generation through Gemini Omni using asynchronous job polling, server-side video-file download, and MP4 playback.
- Browser speech input/output, chat history stored locally, responsive mobile layout, and installable PWA shell.

## Deployment

The static frontend is deployed to GitHub Pages by `.github/workflows/deploy.yml` on pushes to `main`. The AI API is a Supabase Edge Function named `luttapi-ai`.

## Required server secrets

Set provider API keys as Supabase Edge Function secrets. Never put these keys in the public repository or browser code:

- `OPENAI_API_KEY`
- `ANTHROPIC_API_KEY`
- `GEMINI_API_KEY`

Optional model overrides:

- `GEMINI_MODEL` (default: `gemini-3.8-flash`)
- `OPENAI_IMAGE_MODEL` (default: `gpt-image-2.6-flare`)
- `GEMINI_IMAGE_MODEL` (default: `gemini-3.1-flash-image`)
- `GEMINI_VIDEO_MODEL` (default: `gemini-omni-1.2-flash`)

A provider is only usable when its key is present, valid, enabled for the selected model, and has available quota/billing. The app does not add a user-facing credit wallet, but provider usage can incur charges and provider quotas/rate limits still apply. Truly unlimited free generation cannot be guaranteed by a frontend or hosting change.

## Security and operational notes

- Provider keys stay server-side in Supabase secrets.
- Guest abuse protection applies best-effort per-runtime/IP request windows (chat, image planning, image, video, and diagnostics). This is not a globally shared quota; use a shared store for stronger multi-instance enforcement. Provider quotas and billing still apply.
- Guest chat history is stored in the current browser's local storage; it is not synced between devices.
- Image/video generation needs internet and a configured provider account with model access and billing.
- Browser voice input depends on browser speech-recognition support; voice output uses the browser's speech synthesis.

## Install

- Android: open the site in Chrome and choose Install app / Add to Home screen.
- iPhone: open in Safari, tap Share, then Add to Home Screen.


## Image and video generation

The Image Studio supports square, landscape (16:9), and portrait (9:16) output, with standard, high-resolution, and maximum-quality settings. Gemini Flash Image uses documented 1K/2K image-size settings; OpenAI GPT Image 2.6 Flare uses matching square, 16:9 landscape, and 9:16 portrait dimensions with medium, high, or max quality. The image planner creates a scene blueprint before rendering. Video generation uses Gemini Omni 1.2 Flash with an inline MP4 response; generation remains subject to provider account access, quotas, and billing. Guest access has no app-side credit counter, but it is not an unlimited-free provider entitlement.
