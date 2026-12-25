# Luttapi Auto backup notes

This source archive contains the GitHub Pages website and the deployed Supabase Edge Function source (version 49).

## Included
- Website/PWA frontend, styling, icon and service worker
- GitHub Pages deployment workflow
- Supabase Edge Function source at `supabase/functions/luttapi-ai/index.ts`
- Public web research Edge Function source at `supabase/functions/luttapi-research/index.ts`
- Supabase function config with JWT verification disabled to match the deployed guest-access setup
- This backup guide

## Chat history and uploaded files
Luttapi Auto currently stores chat history in the browser's local storage under the key `luttapi_chats`. It is not stored in the Supabase database and does not sync across devices. The Supabase project currently has no application tables in its public schema and no stored app uploads in Supabase Storage.

Files attached in the current chat flow are parsed in the browser and their extracted text is placed into the chat message; the original file bytes are not uploaded or retained by the app. Therefore this repository ZIP cannot contain a user's browser-local conversations or original uploaded files. To include them, export them from the exact browser/device that has them. Do not send API keys, Supabase service-role keys, passwords, access tokens, or other secrets.

## Restore / deploy
1. Extract the ZIP.
2. Deploy the static website from the repository root using the included GitHub Actions workflow.
3. Deploy the Edge Function from `supabase/functions/luttapi-ai` to your own Supabase project.
4. Configure provider API keys as Supabase Edge Function secrets: `OPENAI_API_KEY`, `ANTHROPIC_API_KEY`, and `GEMINI_API_KEY`, and optional `GROQ_API_KEY`. For free website publishing, configure `GITHUB_TOKEN`. Do not put secrets in source control.
5. Set the frontend Supabase project URL and anon key in `app.js` for a different Supabase project.

## Important
This is a source-code backup, not a database snapshot or secrets export. Provider API keys, billing, Supabase project configuration, GitHub repository settings, deployment secrets, and user-specific browser local storage are not exported.


## Exporting browser chat history

Open the deployed Luttapi Auto app on the browser/device that contains your chats. In the left sidebar, choose **Export chat data**. The app downloads a JSON backup of the local chat history, including extracted text from files that were attached to chat messages. Original uploaded file bytes are not retained by the app, so keep the original documents separately. The JSON export is private to the person who downloads it; do not share it publicly.
