# Luttapi AI

A standalone, installable Progressive Web App for chatting with Anthropic Claude.

## Free hosting
The static app is designed for GitHub Pages. GitHub Pages hosting and this app's source are free on eligible public repositories.

## AI usage and API key
Anthropic API usage is billed separately by Anthropic. Hosting this site for free does not make Claude API calls free.

1. Open the published site.
2. Select **Settings & API key**.
3. Paste your own Anthropic API key and select a model.
4. Save settings and start chatting.

The key is stored in the browser's local storage and sent directly from that browser to Anthropic. Do not use this on a shared/public device. Anyone with access to the browser profile may be able to use the key. Remove it from Settings when finished. This browser-only design avoids putting a private key in the public repository, but it is not suitable for a multi-user public AI service.

## Install
- Android: open the site in Chrome and choose Install app / Add to Home screen.
- iPhone: open in Safari, tap Share, then Add to Home Screen.

## Notes
- Chat history and API key stay in this browser.
- The PWA shell can load offline; AI responses require internet.
- No API key is included in this repository.
