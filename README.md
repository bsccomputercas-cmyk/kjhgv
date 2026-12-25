# Luttapi AI

**Creator and developer: Jubith Lal.**

Official attribution: Luttapi AI was created and developed by Jubith Lal. Luttapi AI is created and developed by Jubith Lal.

Luttapi Auto is a public, installable progressive web app with Supabase email/password accounts and an optional browser-only guest mode.

## Features

- Automatic routing across configured OpenAI, Anthropic Claude, Google Gemini, and Groq text models, with provider fallback.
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
- `GROQ_API_KEY` (optional fast fallback)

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


## ChatGPT and document analysis

The AI provider menu exposes ChatGPT through the OpenAI API connection using the server-side `OPENAI_API_KEY` secret and GPT-6.2 Sol. A ChatGPT consumer subscription does not substitute for API access. Use the paperclip in the chat composer to attach PDF, DOCX, XLSX, XLS, CSV, TSV, TXT, Markdown, JSON, HTML, XML, common source-code and text files. Files are parsed locally in the browser and extracted text is sent with the prompt (up to 10 MB per file and 60,000 characters total per message). Scanned/image-only PDFs and image attachments are not OCR-processed; the file must contain selectable text.


## Accounts and cloud sync

- Email/password sign-up, sign-in, password reset, and sign-out use Supabase Auth.
- Users can continue as a guest; guest chat history and reminders remain in that browser.
- Signed-in users sync chat history and reminders to Supabase tables protected by row-level security, with each user restricted to their own rows.
- Google sign-in is present in the UI, but requires a Google OAuth client ID/secret configured in Supabase Auth and the GitHub Pages redirect URL allow-listed. Those credentials are not stored in this repository.

## Reminders, settings, and generated websites

- Reminders sync for signed-in accounts and remain local for guests. Browser notifications and spoken alerts are checked while the Luttapi page is open. They are not guaranteed when the browser/device is fully closed; reliable background delivery needs push infrastructure or a native app.
- Settings include a preferred response language and live provider-key presence checks. A configured key is not proof that the provider model, billing, or quota is working; use the connection test for that.
- Website Builder can preview a generated standalone HTML file and export it. Multi-file sites are also packaged as a ZIP when the model returns FILE blocks.

## Mobile and device-control boundaries

- The current mobile application is an installable PWA, not a separately signed native Android APK.
- App Control, background wake-word listening, Android device control, and external app automation are not connected. They require native app code or explicitly authorized integrations and must not be presented as active features.


Release note: account sign-in, per-user cloud history, reminders, settings, and the latest AI provider request updates are included in the current source tree.


## Reliability fixes (December 2026)

- Chat requests retain the latest 38 conversation messages so the backend's 40-message request limit (including the system instruction) is respected. Older messages remain in the saved chat history.
- A temporary cloud-history sync failure no longer prevents the AI request from being sent or hides an answer that was already generated; the browser keeps its local copy and logs the sync issue.
- The deployed Supabase Edge Function source is tracked in `supabase/functions/luttapi-ai` and the public-web research function is tracked in `supabase/functions/luttapi-research`.
- The research endpoint currently searches public DuckDuckGo results; it cannot search private databases, paywalled archives, or every file on the internet. Answers should cite returned source URLs and disclose search limits.
- Free website publishing uses GitHub Pages and requires a server-side `GITHUB_TOKEN` secret with repository and Pages permissions. Never place that token in the frontend or repository.


## Video Studio (expanded)

The Video Studio accepts ZIP archives and nested ZIPs, inventories source media, samples source frames for Gemini edit planning, and renders MP4 exports in browser FFmpeg. Implemented operations include multi-clip merge and reorder, side-by-side split screen, crossfade transitions, trim and remove ranges, silence detection/removal, speed/reverse, final-frame hold, animated zoom/pan keyframes, colour correction, .cube LUTs, crop/fit, basic deshake stabilization, video/audio denoise, picture-in-picture, chroma key, title and watermark overlays, SRT/VTT subtitle burn-in, Gemini speech-to-SRT transcription, subtitle translation, replacement audio, voice-over mixing, audio offset, audio extraction, scene-change detection, thumbnails, split-clip ZIP export, compression, and MP4 title metadata. Blur is whole-frame only; metadata editing currently sets the title field.

Project import reads basic CMX3600 EDL, FCPXML, and XML clip order when referenced media exists in the ZIP. Proprietary Premiere Pro, DaVinci Resolve, After Effects and similar project formats are not fully imported. Resolution scaling is not AI super-resolution. Gemini planning uses sampled keyframes rather than exhaustive scene-by-scene analysis. Speech transcription converts the selected timeline to mono 16 kHz WAV and limits the upload to 3.5 MB. Browser FFmpeg can fail on large/unsupported files or low-memory devices; a dedicated server renderer would require separately provisioned infrastructure and may incur cost. The original ZIP is never overwritten.
