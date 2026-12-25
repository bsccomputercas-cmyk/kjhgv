const fs = require("node:fs");
const assert = require("node:assert/strict");
const edge = fs.readFileSync("supabase/functions/luttapi-ai/index.ts", "utf8");
const app = fs.readFileSync("app.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");
const checks = [
  ["Auto chat routes only through free-tier Groq and Gemini", edge.includes('const order = ["groq", "gemini"]')],
  ["Groq production model is GPT-OSS 120B", edge.includes('"openai/gpt-oss-120b"')],
  ["Gemini uses Flash Lite model without paid/custom model override", edge.includes("gemini-3.5-flash-lite") && !edge.includes('Deno.env.get("GEMINI_MODEL")')],
  ["Paid OpenAI and Anthropic are excluded from health and auto routing", edge.includes("openai: false") && edge.includes("anthropic: false")],
  ["Image generation uses only the free hosted renderer", edge.includes("classicFreeImage(prompt") && edge.includes("FREE_IMAGE_PROVIDER_UNAVAILABLE")],
  ["Free image endpoint rate is limited to one request per 45 seconds per IP", edge.includes("image: { limit: 1, windowMs: 45_000 }") && edge.includes("one image per 45 seconds per IP")],
  ["Hosted video generation is explicitly disabled on free-only plan", edge.includes("VIDEO_GENERATION_NOT_AVAILABLE_ON_FREE_TIER") && html.includes("Not available on free tier")],
  ["Paid music fingerprint provider is not called", edge.includes("MUSIC_RECOGNITION_NOT_AVAILABLE_ON_FREE_TIER") && !edge.includes("https://api.audd.io/")],
  ["UI exposes only free-tier chat providers", !html.includes('data-provider="openai"') && !html.includes('data-provider="anthropic"') && html.includes("Compare free AIs")],
  ["Settings disclose provider quotas and unavailable free services", html.includes("Free hosted services and limits") && html.includes("quotas are shared")],
  ["Image renderer uses one free provider path", app.includes('provider:"free"') && app.includes("free hosted renderer") && !app.includes('preferred==="openai"?"gemini":"openai"')]
];
let failed = 0;
for (const [name, ok] of checks) { console.log((ok ? "PASS " : "FAIL ") + name); if (!ok) failed++; }
if (failed) process.exitCode = 1;
