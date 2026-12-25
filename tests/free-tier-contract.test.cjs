const fs = require("node:fs");
const edge = fs.readFileSync("supabase/functions/luttapi-ai/index.ts", "utf8");
const instagram = fs.readFileSync("supabase/functions/instagram-connect/index.ts", "utf8");
const app = fs.readFileSync("app.js", "utf8");
const downloader = fs.readFileSync("media-downloader.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");
const checks = [
  ["Auto chat routes only through free-tier Groq and Gemini", edge.includes('const order = ["groq", "gemini"]')],
  ["Groq production model is GPT-OSS 120B", edge.includes('"openai/gpt-oss-120b"')],
  ["Gemini uses Flash Lite without paid/custom model override", edge.includes("gemini-3.5-flash-lite") && !edge.includes('Deno.env.get("GEMINI_MODEL")')],
  ["Auto mode stays on free-tier Groq and Gemini only", edge.includes('const order = ["groq", "gemini"]') && edge.includes("Auto mode is intentionally restricted")],
  ["ChatGPT is available only with a server-side OpenAI key", edge.includes('openai: Boolean(Deno.env.get("OPENAI_API_KEY"))') && edge.includes('if (!key) return response({ error: "OpenAI is not configured.')],
  ["Health reports chat available when any supported provider is configured", edge.includes("features: { chat: providers.openai || providers.gemini || providers.groq")],
  ["ChatGPT uses the OpenAI Responses API", edge.includes("https://api.openai.com/v1/responses") && edge.includes('model: "gpt-6.3-astra"')],
  ["Strict provider routing explicitly supports ChatGPT", edge.includes('["openai", "gemini", "groq"].includes(normalizedProvider)')],
  ["Image generation supports the no-key renderer and optional Flux model", edge.includes("classicFreeImage(prompt") && edge.includes("FREE_IMAGE_PROVIDER_UNAVAILABLE") && edge.includes("fluxFreeImage(prompt") && edge.includes("POLLINATIONS_API_KEY") && app.includes("provider:imageProvider")],
  ["AI endpoints use shared database-backed rate limits", edge.includes("rpc(\"consume_ai_rate_limit\"") && edge.includes("image: { limit: 1, windowMs: 60_000 }") && edge.includes("RATE_LIMIT_SERVICE_UNAVAILABLE")],
  ["Public GitHub publishing is disabled until admin authorization exists", edge.includes("PUBLISHING_TEMPORARILY_DISABLED") && edge.includes("Public website publishing is temporarily disabled")],
  ["Instagram Reel uploads no longer publish public storage URLs", app.includes("private Reel publishing schedule") && !app.includes("getPublicUrl(path)")],
  ["Instagram scheduler secret is checked against Vault instead of hardcoded in source", instagram.includes('rpc("verify_instagram_cron_secret"') && !instagram.includes("CRON_SECRET =")],
  ["Instagram publishing uses short-lived signed URLs from private storage", instagram.includes("createSignedUrl(job.video_path, 60 * 60)") && instagram.includes("video_url:signed.signedUrl")],
  ["Instagram scheduling verifies each user's private storage path", instagram.includes('const prefix = user.id + "/"') && instagram.includes("path.startsWith(prefix)") && !instagram.includes("body.video_url?.startsWith")],
  ["Hosted video generation explicitly unavailable on free tier", edge.includes("VIDEO_GENERATION_NOT_AVAILABLE_ON_FREE_TIER") && html.includes("Not available on free tier")],
  ["Free Gemini audio analysis replaces paid music fingerprint provider", edge.includes("GEMINI_API_KEY") && edge.includes("gemini-2.5-flash") && edge.includes("audio analysis") && !edge.includes("https://api.audd.io/")],
  ["UI exposes ChatGPT, Gemini and Groq provider choices", html.includes('data-provider="openai"') && html.includes('data-provider="gemini"') && html.includes('data-provider="groq"') && !html.includes('data-provider="anthropic"')],
  ["Settings disclose ChatGPT billing and AI Horde image provider limits", html.includes("OPENAI_API_KEY") && html.includes("billed separately") && html.includes("AI Horde") && html.includes("No hosted AI image model is unlimited")],
  ["Guest mode passes chat send-session guard", app.includes('if(isGuest)return {id:"local-guest",is_anonymous:true}')],
  ["Switching tools hides the downloader and only shows the image blueprint in image mode", app.includes("function openTool(which){") && app.includes("if(downloaderPanel)downloaderPanel.hidden=true;") && app.includes('blueprintPanel.hidden=which!=="image"')],
  ["Downloader validates HTTP(S) and enforces a 250 MB streaming cap", downloader.includes('["http:","https:"]') && downloader.includes("received>MAX_BYTES")],
  ["Downloader provides safe CORS fallback link", downloader.includes("setFallback(url.href)") && html.includes('id="mediaSourceFallback"') && html.includes('rel="noopener noreferrer"')],
  ["Downloader supports cancellation and live progress", downloader.includes("activeController.abort()") && downloader.includes('say(length?("Downloading "')]
];
let failed = 0;
for (const [name, ok] of checks) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; }
if (failed) process.exitCode = 1;
