import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const supabaseAdmin = createClient(Deno.env.get("SUPABASE_URL")!, Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!, { auth: { persistSession: false } });

const allowedOrigins = new Set([
  "https://bsccomputercas-cmyk.github.io",
  "https://luttapi-ai.onrender.com",
  "http://localhost:5173",
  "http://127.0.0.1:5500"
]);
const cors = {
  "Access-Control-Allow-Origin": "https://bsccomputercas-cmyk.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "GET, POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};

function response(data: unknown, status = 200, origin = "") {
  const headers = { ...cors, "Content-Type": "application/json", "Cache-Control": "no-store" };
  if (origin && allowedOrigins.has(origin)) headers["Access-Control-Allow-Origin"] = origin;
  return new Response(JSON.stringify(data), { status, headers });
}

function bytesToBase64(bytes: Uint8Array) {
  let binary = "";
  const chunkSize = 0x8000;
  for (let offset = 0; offset < bytes.length; offset += chunkSize) {
    binary += String.fromCharCode(...bytes.subarray(offset, offset + chunkSize));
  }
  return btoa(binary);
}
async function fluxFreeImage(prompt: string, aspectRatio: string) {
  const key = Deno.env.get("POLLINATIONS_API_KEY");
  if (!key) throw new Error("Flux is not configured. Add POLLINATIONS_API_KEY as a Supabase Edge Function secret. Pollinations may require an eligible free quota or account balance.");
  const dimensions = aspectRatio === "16:9" ? [1024, 576] : aspectRatio === "9:16" ? [576, 1024] : aspectRatio === "4:5" ? [768, 960] : [1024, 1024];
  const url = "https://gen.pollinations.ai/image/" + encodeURIComponent(prompt.slice(0, 3000)) + "?model=black-forest-labs%2Fflux.1-schnell&width=" + dimensions[0] + "&height=" + dimensions[1] + "&nologo=true";
  const upstream = await providerRequest(url, { method: "GET", headers: { "Accept": "image/*", "Authorization": "Bearer " + key } });
  const mime = (upstream.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!upstream.ok || !mime.startsWith("image/")) { const detail = mime.startsWith("text/") ? (await upstream.text()).slice(0, 220) : "Flux endpoint did not return an image."; throw new Error("Pollinations Flux failed (" + upstream.status + "): " + detail); }
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (!bytes.length) throw new Error("Flux returned an empty image.");
  return { image: bytesToBase64(bytes), mime_type: mime, provider: "Pollinations Flux.1 Schnell", model: "black-forest-labs/flux.1-schnell", quality_note: "1024px-class output; provider account quota, model availability and pricing apply." };
}

async function classicFreeImage(prompt: string, aspectRatio: string) {
  const dimensions = aspectRatio === "16:9" ? [768, 432] : aspectRatio === "9:16" ? [432, 768] : aspectRatio === "4:5" ? [614, 768] : [768, 768];
  const url = "https://image.pollinations.ai/prompt/" + encodeURIComponent(prompt.slice(0, 1800)) +
    "?width=" + dimensions[0] + "&height=" + dimensions[1] + "&nologo=true";
  const upstream = await providerRequest(url, { method: "GET", headers: { "Accept": "image/*" } });
  const mime = (upstream.headers.get("content-type") || "").split(";")[0].toLowerCase();
  if (!upstream.ok || !mime.startsWith("image/")) {
    const detail = mime.startsWith("text/") ? (await upstream.text()).slice(0, 180) : "Free image endpoint did not return an image.";
    throw new Error("Free image fallback unavailable (" + upstream.status + "): " + detail);
  }
  const bytes = new Uint8Array(await upstream.arrayBuffer());
  if (!bytes.length) throw new Error("Free image endpoint returned an empty image.");
  return { image: bytesToBase64(bytes), mime_type: mime, provider: "Pollinations Classic", model: "sana", auto_fallback: true, quality_note: "Free classic endpoint; 768px maximum and one image per 45 seconds per IP." };
}

async function downloadGeminiVideo(uri: string, key: string) {
  const parsed = new URL(uri);
  if (parsed.protocol !== "https:" || parsed.hostname !== "generativelanguage.googleapis.com") {
    throw new Error("Gemini returned an unsupported video download URL.");
  }
  // Interactions can return a Files API resource URI or a direct download URI.
  // Normalize resource URIs to the media-download route before fetching bytes.
  if (/^\/v1beta\/files\/[^/]+$/.test(parsed.pathname)) {
    parsed.pathname += ":download";
    parsed.searchParams.set("alt", "media");
  }
  const upstream = await providerRequest(parsed.toString(), {
    method: "GET",
    headers: { "x-goog-api-key": key }
  });
  if (!upstream.ok) {
    const data = await readJson(upstream);
    throw new Error(data?.error?.message || "Gemini video download failed (" + upstream.status + ").");
  }
  const mimeType = (upstream.headers.get("content-type") || "video/mp4").split(";")[0];
  return { video: bytesToBase64(new Uint8Array(await upstream.arrayBuffer())), mime_type: mimeType };
}

// Best-effort per-runtime guest abuse protection. This is not a global billing quota;
// production-wide enforcement should use a shared store (e.g. Supabase/Redis).
const ratePolicies: Record<string, { limit: number; windowMs: number }> = {
  // These are shared, database-backed per-IP limits, not per-runtime memory counters.
  // Keep expensive AI/media routes tighter than catalogue lookups.
  "media-search": { limit: 20, windowMs: 60_000 },
  "music-recognize": { limit: 3, windowMs: 60_000 },
  chat: { limit: 15, windowMs: 60_000 },
  "image-plan": { limit: 5, windowMs: 60_000 },
  "video-plan": { limit: 3, windowMs: 60_000 },
  "video-transcribe": { limit: 3, windowMs: 60_000 },
  "video-translate": { limit: 5, windowMs: 60_000 },
  image: { limit: 1, windowMs: 60_000 },
  "image-flux": { limit: 1, windowMs: 60_000 },
  video: { limit: 1, windowMs: 60 * 60_000 },
  "video-status": { limit: 20, windowMs: 60_000 },
  "provider-test": { limit: 1, windowMs: 10 * 60_000 }
};

async function globalRateLimit(req: Request, action: string) {
  const policy = ratePolicies[action];
  if (!policy) return null;
  const ip = (req.headers.get("cf-connecting-ip") || req.headers.get("x-real-ip") || req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim().slice(0, 100) || "unknown";
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(action + ":" + ip));
  const key = Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("");
  const { data, error } = await supabaseAdmin.rpc("consume_ai_rate_limit", {
    p_key: key,
    p_limit: policy.limit,
    p_window_seconds: Math.ceil(policy.windowMs / 1000)
  });
  if (error) {
    console.error("Global rate-limit check failed:", error.message);
    return response({ error: "The shared abuse-protection service is temporarily unavailable. Please retry shortly.", code: "RATE_LIMIT_SERVICE_UNAVAILABLE" }, 503, req.headers.get("origin") || "");
  }
  const result = Array.isArray(data) ? data[0] : data;
  if (!result?.allowed) {
    return response({ error: "This action has reached its shared usage limit. Please wait and try again.", code: "GUEST_RATE_LIMITED", retry_after_seconds: Number(result?.retry_after_seconds || 60) }, 429, req.headers.get("origin") || "");
  }
  return null;
}

function configured() {
  // Auto mode is intentionally restricted to providers with a no-cost developer tier.
  // OpenAI is available only when explicitly selected and configured with a server-side key.
  return {
    openai: Boolean(Deno.env.get("OPENAI_API_KEY")),
    anthropic: false,
    gemini: Boolean(Deno.env.get("GEMINI_API_KEY")),
    groq: Boolean(Deno.env.get("GROQ_API_KEY"))
  };
}
async function readJson(upstream: Response) {
  const raw = await upstream.text();
  try { return JSON.parse(raw); }
  catch { return { error: { message: raw.slice(0, 500) || "The AI provider returned an unreadable response." } }; }
}
async function providerRequest(url: string, init: RequestInit) {
  const controller = new AbortController();
  const timeout = setTimeout(() => controller.abort(), 150_000);
  try {
    return await fetch(url, { ...init, signal: controller.signal });
  } finally {
    clearTimeout(timeout);
  }
}
function providerError(name: string, status: number, data: any, origin = "") {
  const detail = data?.error?.message || data?.message || "The provider rejected the request.";
  return response({ error: name + " error (" + status + "): " + String(detail).slice(0, 700), provider: name }, status >= 400 && status < 600 ? status : 502, origin);
}

function extractOpenAIText(data: any) {
  if (typeof data?.output_text === "string" && data.output_text.trim()) return data.output_text.trim();
  return (data?.output || []).filter((item: any) => item.type === "message")
    .flatMap((item: any) => item.content || [])
    .filter((part: any) => part.type === "output_text" && typeof part.text === "string")
    .map((part: any) => part.text).join("\n").trim();
}
function openAIContent(message: any) {
  const content: any[] = [{ type: "input_text", text: String(message.content || "").slice(0, 60000) }];
  for (const attachment of (Array.isArray(message.attachments) ? message.attachments : [])) {
    if (attachment?.kind === "image" && typeof attachment.data === "string") {
      content.push({ type: "input_image", image_url: "data:" + attachment.mime_type + ";base64," + attachment.data, detail: "auto" });
    } else if (attachment?.kind === "video" && Array.isArray(attachment.frames)) {
      for (let i = 0; i < attachment.frames.length; i++) content.push({ type: "input_image", image_url: "data:image/jpeg;base64," + attachment.frames[i], detail: "low" });
    }
  }
  return content;
}
function geminiParts(message: any) {
  const parts: any[] = [{ text: String(message.content || "").slice(0, 60000) }];
  for (const attachment of (Array.isArray(message.attachments) ? message.attachments : [])) {
    if (attachment?.kind === "image" && typeof attachment.data === "string") {
      parts.push({ inline_data: { mime_type: attachment.mime_type, data: attachment.data } });
    } else if (attachment?.kind === "video" && Array.isArray(attachment.frames)) {
      parts.push({ text: "Video duration: " + Number(attachment.duration_seconds || 0) + " seconds. The following are timestamp-ordered sampled frames; describe only what is visible and note that audio was not analyzed." });
      for (let i = 0; i < attachment.frames.length; i++) {
        parts.push({ text: "Video frame " + (i + 1) + " of " + attachment.frames.length });
        parts.push({ inline_data: { mime_type: "image/jpeg", data: attachment.frames[i] } });
      }
    }
  }
  return parts;
}
async function testProvider(name: "openai" | "anthropic" | "gemini" | "groq") {
  const keyName = name === "openai" ? "OPENAI_API_KEY" : name === "anthropic" ? "ANTHROPIC_API_KEY" : name === "groq" ? "GROQ_API_KEY" : "GEMINI_API_KEY";
  const key = Deno.env.get(keyName);
  if (!key) return { provider: name, configured: false, ok: false, error: "API key is not configured in server secrets." };
  try {
    let upstream: Response;
    if (name === "openai" || name === "groq") {
      if (name === "groq") {
        upstream = await providerRequest("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "openai/gpt-oss-120b", messages: [{ role: "user", content: "Reply with exactly: OK" }], max_completion_tokens: 16 })
        });
      } else {
        upstream = await providerRequest("https://api.openai.com/v1/responses", {
          method: "POST",
          headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "gpt-6.3-astra", input: "Reply with exactly: OK", max_output_tokens: 16, reasoning: { effort: "low" } })
        });
      }
    } else if (name === "anthropic") {
      upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 256, messages: [{ role: "user", content: "Reply with exactly: OK" }] })
      });
    } else {
      upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Reply with exactly: OK" }] }], generationConfig: { maxOutputTokens: 16 } })
      });
    }
    const data = await readJson(upstream);
    if (!upstream.ok) return { provider: name, configured: true, ok: false, status: upstream.status, error: String(data?.error?.message || data?.message || "Provider rejected the test request.").slice(0, 350) };
    const text = name === "openai"
      ? extractOpenAIText(data)
      : name === "groq"
        ? data.choices?.[0]?.message?.content
        : name === "anthropic"
        ? (data.content || []).filter((part: any) => part.type === "text").map((part: any) => part.text).join(" ")
        : (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join(" ");
    return { provider: name, configured: true, ok: typeof text === "string" && text.trim().length > 0, status: upstream.status, error: typeof text === "string" && text.trim() ? null : "Provider responded without text output." };
  } catch (error) {
    return { provider: name, configured: true, ok: false, error: (error instanceof Error ? error.message : "Connection failed.").slice(0, 350) };
  }
}

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || "";
  if (origin && !allowedOrigins.has(origin)) return response({ error: "Origin not allowed." }, 403, origin);
  if (req.method === "OPTIONS") return new Response("ok", { headers: { ...cors, ...(origin && allowedOrigins.has(origin) ? { "Access-Control-Allow-Origin": origin } : {}) } });
  if (req.method === "GET") {
    if (new URL(req.url).searchParams.get("action") === "health") {
      const providers = configured();
      return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: providers.openai || providers.gemini || providers.groq, image: true, videoRendering: false, browserVoice: true, musicRecognition: Boolean(Deno.env.get("GEMINI_API_KEY")), mediaSearch: true, freeHosting: false } }, 200, origin);
    }
    return response({ error: "Use ?action=health for status, or POST for AI requests." }, 405, origin);
  }
  if (req.method !== "POST") return response({ error: "Use POST." }, 405, origin);

  let body: Record<string, unknown>;
  try {
    const declaredLength = Number(req.headers.get("content-length") || 0);
    if (Number.isFinite(declaredLength) && declaredLength > 15_000_000) {
      return response({ error: "Request body is too large. Maximum request size is 15 MB." }, 413, origin);
    }
    const rawBody = await req.text();
    if (new TextEncoder().encode(rawBody).byteLength > 15_000_000) {
      return response({ error: "Request body is too large. Maximum request size is 15 MB." }, 413, origin);
    }
    body = JSON.parse(rawBody);
    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return response({ error: "Invalid JSON request body." }, 400, origin);
    }
  } catch {
    return response({ error: "Invalid JSON request body." }, 400, origin);
  }

  if (body.action === "health") {
    const providers = configured();
    return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: providers.openai || providers.gemini || providers.groq, image: true, videoRendering: false, browserVoice: true, musicRecognition: Boolean(Deno.env.get("GEMINI_API_KEY")), mediaSearch: true, freeHosting: false } }, 200, origin);
  }

  if (body.action === "publish-site") {
    return response({ error: "Public website publishing is temporarily disabled while account ownership and administrator-only publishing are secured.", code: "PUBLISHING_TEMPORARILY_DISABLED" }, 403, origin);
  }

  const limited = await globalRateLimit(req, body.action === "image" && body.provider === "flux" ? "image-flux" : String(body.action || ""));
  if (limited) return limited;

  if (body.action === "publish-site") {
    const token = Deno.env.get("GITHUB_TOKEN");
    if (!token) return response({ error: "Free one-click hosting is not connected yet. Add a GitHub personal access token as the Supabase Edge Function secret GITHUB_TOKEN with repository contents and Pages administration permissions." }, 503, origin);
    const rawName = typeof body.site_name === "string" ? body.site_name : "luttapi-site";
    const slug = rawName.toLowerCase().replace(/[^a-z0-9-]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 35) || "luttapi-site";
    if (!Array.isArray(body.files) || body.files.length < 1 || body.files.length > 50) return response({ error: "Provide 1–50 website files." }, 400, origin);
    const files: { path: string; content: string }[] = [];
    let totalBytes = 0;
    for (const item of body.files) {
      const path = typeof item?.path === "string" ? item.path.replace(/\\/g, "/").replace(/^\/+/, "") : "";
      const content = typeof item?.content === "string" ? item.content : "";
      if (!path || path.split("/").some((part: string) => !part || part === "." || part === "..") || /^(\.env($|\.)|.*\/\.env($|\.))/i.test(path) || /(^|\/)(id_rsa|.*\.pem|.*\.key)$/i.test(path)) return response({ error: "Unsafe website file path or secret file rejected: " + path }, 400, origin);
      totalBytes += new TextEncoder().encode(content).length;
      if (totalBytes > 1_500_000) return response({ error: "The generated website is larger than the 1.5 MB free-hosting upload limit." }, 413, origin);
      files.push({ path, content });
    }
    if (!files.some((file) => file.path.toLowerCase() === "index.html")) return response({ error: "Free static hosting requires a root index.html file. Build a static website or use a hosting service that supports your framework." }, 400, origin);
    const gh = async (url: string, init: RequestInit = {}) => {
      const response = await fetch(url, { ...init, headers: { "Authorization": "Bearer " + token, "Accept": "application/vnd.github+json", "X-GitHub-Api-Version": "2022-11-28", "Content-Type": "application/json", ...(init.headers || {}) }, signal: AbortSignal.timeout(25000) });
      const data = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error("GitHub API " + response.status + ": " + String(data.message || "request failed").slice(0, 260));
      return data;
    };
    try {
      const user = await gh("https://api.github.com/user");
      const owner = String(user.login || "");
      if (!owner) throw new Error("GitHub did not return the account name.");
      const repoName = "luttapi-" + slug + "-" + Date.now().toString(36).slice(-5);
      const created = await gh("https://api.github.com/user/repos", { method: "POST", body: JSON.stringify({ name: repoName, description: "Website generated with Luttapi Auto", private: false, auto_init: true }) });
      const branchName = String(created.default_branch || "main");
      const branch = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/git/ref/heads/" + branchName);
      const commit = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/git/commits/" + branch.object.sha);
      const tree = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/git/trees", { method: "POST", body: JSON.stringify({ base_tree: commit.tree.sha, tree: files.map((file) => ({ path: file.path, mode: "100644", type: "blob", content: file.content })) }) });
      const nextCommit = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/git/commits", { method: "POST", body: JSON.stringify({ message: "Publish website generated with Luttapi Auto", tree: tree.sha, parents: [branch.object.sha] }) });
      await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/git/refs/heads/" + branchName, { method: "PATCH", body: JSON.stringify({ sha: nextCommit.sha }) });
      let pages: any;
      try { pages = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/pages", { method: "POST", body: JSON.stringify({ build_type: "legacy", source: { branch: branchName, path: "/" } }) }); }
      catch (error) { if (!String(error).includes("409") && !String(error).includes("422")) throw error; pages = await gh("https://api.github.com/repos/" + owner + "/" + repoName + "/pages"); }
      return response({ ok: true, owner, repository: repoName, repository_url: created.html_url, website_url: String(pages.html_url || ("https://" + owner + ".github.io/" + repoName + "/")), status: "deployment_requested", note: "GitHub Pages build may take a few minutes to become available." }, 200, origin);
    } catch (error) {
      return response({ error: "Could not publish the website. " + (error instanceof Error ? error.message : "GitHub hosting request failed.") }, 502, origin);
    }
  }

  if (body.action === "provider-test") {
    const tests = [];
    for (const name of ["groq", "gemini", "openai"] as const) tests.push(await testProvider(name));
    return response({ ok: tests.some((test) => test.ok), tests }, 200, origin);
  }

  try {
    if (body.action === "video-transcribe") {
      const key = Deno.env.get("GEMINI_API_KEY");
      if (!key) return response({ error: "Speech transcription requires GEMINI_API_KEY in Supabase Edge Function secrets." }, 503, origin);
      const audio = body.audio && typeof body.audio === "object" ? body.audio as Record<string, unknown> : {};
      const mime = audio.mime_type === "audio/wav" ? "audio/wav" : "";
      const data = typeof audio.data === "string" ? audio.data : "";
      if (!mime || !data || data.length > 4_800_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return response({ error: "Provide a valid mono WAV transcription input under 3.5 MB." }, 413, origin);
      const language = typeof body.language === "string" ? body.language.slice(0, 60) : "Auto detect";
      const prompt = "Transcribe this audio faithfully. Return ONLY valid SubRip SRT subtitles with sequential cue numbers, timestamps in HH:MM:SS,mmm format, and concise readable caption lines. Do not add explanations or markdown. Preserve the spoken language" + (language && language !== "Auto detect" ? " and transcribe in " + language : "") + ". Do not invent words. If speech is unclear, omit uncertain words rather than guessing.";
      const model = "gemini-3.5-flash-lite";
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: mime, data } }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 8192 } })
      });
      const result = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini speech transcription", upstream.status, result, origin);
      const srt = (result.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("").trim().replace(/^\x60{3}(?:srt|text)?\s*/i, "").replace(/\s*\x60{3}$/, "");
      if (!srt || !srt.includes("-->")) return response({ error: "Gemini returned no usable timestamped subtitles." }, 502, origin);
      return response({ srt, provider: "gemini", model }, 200, origin);
    }
    if (body.action === "video-translate") {
      const key = Deno.env.get("GEMINI_API_KEY");
      if (!key) return response({ error: "Caption translation requires GEMINI_API_KEY in Supabase Edge Function secrets." }, 503, origin);
      const srt = typeof body.srt === "string" ? body.srt.slice(0, 60_000) : "";
      const language = typeof body.language === "string" ? body.language.trim().slice(0, 60) : "";
      if (!srt || !srt.includes("-->") || !language || language === "Auto detect") return response({ error: "Provide valid SRT captions and a target language." }, 400, origin);
      const model = "gemini-3.5-flash-lite";
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: "Translate only the subtitle text into " + language + ". Preserve every cue number and timestamp exactly, preserve the SRT structure, and return only valid SRT without markdown or explanation. Do not add or remove cues.\n\n" + srt }] }], generationConfig: { temperature: 0.1, maxOutputTokens: 8192 } })
      });
      const result = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini caption translation", upstream.status, result, origin);
      const translated = (result.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("").trim().replace(/^\x60{3}(?:srt|text)?\s*/i, "").replace(/\s*\x60{3}$/, "");
      if (!translated || !translated.includes("-->")) return response({ error: "Gemini returned no usable translated SRT captions." }, 502, origin);
      return response({ srt: translated, provider: "gemini", model, language }, 200, origin);
    }
    if (body.action === "video-plan") {
      const key = Deno.env.get("GEMINI_API_KEY");
      if (!key) return response({ error: "Video analysis requires GEMINI_API_KEY in Supabase Edge Function secrets." }, 503, origin);
      const prompt = typeof body.prompt === "string" ? body.prompt.slice(0, 5000) : "";
      const inventory = Array.isArray(body.inventory) ? body.inventory.slice(0, 160) : [];
      const frames = Array.isArray(body.frames) ? body.frames.slice(0, 4) : [];
      if (!frames.length) return response({ error: "No video keyframes were supplied for visual analysis." }, 400, origin);
      const parts: any[] = [{ text: "Analyse these sampled frames from the user's source video and create a conservative edit plan. Do not invent content or edits. User's exact instructions and selected controls: " + prompt + "\nAsset inventory: " + JSON.stringify(inventory) + "\nReturn ONLY JSON with keys trim_start, trim_end, speed, reverse, mute, volume, brightness, contrast, saturation, grayscale, blur, rotate, fade_in, fade_out, unsupported. Defaults: 0,null,1,false,false,1,0,1,1,false,0,0,0,0. Numeric safe ranges: speed .25-4, volume 0-3, brightness -1..1, contrast .5..2, saturation 0..3, blur 0..20, fade durations 0..10. Use timestamps only if explicitly requested. Any requested edit outside this schema must be listed in unsupported, never approximated. Do not add transitions, titles, subtitles, music, overlays or extra polish unless explicitly requested. The requested output duration is a maximum cap; never fabricate footage." }];
      for (const frame of frames) {
        const mime = frame && (frame.mime_type === "image/jpeg" || frame.mime_type === "image/png") ? frame.mime_type : "image/jpeg";
        const data = typeof frame?.data === "string" ? frame.data : "";
        if (!data || data.length > 360000) return response({ error: "Invalid or oversized video analysis frame." }, 413, origin);
        if (typeof frame?.label === "string") parts.push({ text: "Visual reference: " + frame.label.slice(0, 240) });
        parts.push({ inline_data: { mime_type: mime, data } });
      }
      const model = "gemini-3.5-flash-lite";
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts }], generationConfig: { responseMimeType: "application/json", temperature: 0.1, maxOutputTokens: 1800 } })
      });
      const data = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini video analysis", upstream.status, data, origin);
      const text = (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("");
      if (!text) return response({ error: "Gemini returned no video edit plan." }, 502, origin);
      return response({ text, provider: "gemini", model, frames_analysed: frames.length }, 200, origin);
    }
    if (body.action === "media-search") {
      const kind = body.kind === "movie" ? "movie" : body.kind === "song" ? "song" : "";
      const query = typeof body.query === "string" ? body.query.trim().slice(0, 100) : "";
      if (!kind || query.length < 2) return response({ error: "Choose a movie or song and provide its title." }, 400, origin);
      const country = typeof body.country === "string" && /^[A-Z]{2}$/.test(body.country) ? body.country : "IN";
      const upstream = await providerRequest("https://itunes.apple.com/search?term=" + encodeURIComponent(query) + "&entity=" + (kind === "movie" ? "movie" : "song") + "&country=" + country + "&limit=8", { method: "GET", headers: { "Accept": "application/json" } });
      const data = await readJson(upstream);
      if (!upstream.ok) return response({ error: "The public media catalogue search is temporarily unavailable." }, 502, origin);
      const results = (Array.isArray(data.results) ? data.results : []).slice(0, 8).map((item: any) => ({ title: String(item.trackName || item.collectionName || item.artistName || "Untitled").slice(0, 180), artist: String(item.artistName || item.director || "").slice(0, 120), artwork: typeof item.artworkUrl100 === "string" ? item.artworkUrl100 : "", preview_url: typeof item.previewUrl === "string" ? item.previewUrl : "", store_url: typeof item.trackViewUrl === "string" ? item.trackViewUrl : "", release_date: typeof item.releaseDate === "string" ? item.releaseDate.slice(0, 10) : "" }));
      return response({ kind, query, country, results, note: kind === "movie" ? "Check streaming availability with the linked JustWatch page. Store listings do not imply a free full-movie download." : "Previews are short samples; full tracks require an authorised purchase or streaming service." }, 200, origin);
    }

    if (body.action === "music-recognize") {
      const key = Deno.env.get("GEMINI_API_KEY");
      if (!key) return response({ error: "Song identification needs GEMINI_API_KEY in Supabase Edge Function secrets. Gemini's free developer tier may be used subject to its current quota." }, 503, origin);
      const audio = body.audio && typeof body.audio === "object" ? body.audio as Record<string, unknown> : {};
      const mime = audio.mime_type === "audio/wav" ? "audio/wav" : "";
      const data = typeof audio.data === "string" ? audio.data : "";
      if (!mime || !data || data.length > 4_800_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(data)) return response({ error: "Provide a valid WAV recording under 3.5 MB." }, 413, origin);
      const prompt = "Identify the commercially released song heard in this audio sample if possible. Return ONLY valid JSON with keys title, artist, album, confidence, explanation. If you cannot identify it confidently, set title and artist to empty strings and confidence to low. Never invent a song or artist. Do not identify spoken words as a song.";
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-2.5-flash:generateContent", {
        method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
        body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: prompt }, { inline_data: { mime_type: mime, data } }] }], generationConfig: { responseMimeType: "application/json", temperature: 0.1, maxOutputTokens: 512 } })
      });
      const result = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini music identification", upstream.status, result, origin);
      const raw = result.candidates?.[0]?.content?.parts?.map((part: any) => part.text || "").join("") || "";
      let match: any = {};
      try { match = JSON.parse(raw.replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "")); } catch { return response({ error: "The audio model could not return a valid song match. Try a clearer sample." }, 502, origin); }
      const title = typeof match.title === "string" ? match.title.trim().slice(0, 180) : "";
      const artist = typeof match.artist === "string" ? match.artist.trim().slice(0, 180) : "";
      if (!title || !artist) return response({ result: { title: "", artist: "", confidence: "low", explanation: typeof match.explanation === "string" ? match.explanation.slice(0, 300) : "No confident match." }, provider: "Gemini audio analysis", method: "AI audio analysis, not fingerprint matching" }, 200, origin);
      return response({ result: { title, artist, album: typeof match.album === "string" ? match.album.slice(0, 180) : "", confidence: ["high", "medium", "low"].includes(match.confidence) ? match.confidence : "medium", explanation: typeof match.explanation === "string" ? match.explanation.slice(0, 300) : "" }, provider: "Gemini audio analysis", method: "AI audio analysis, not fingerprint matching", search_url: "https://music.youtube.com/search?q=" + encodeURIComponent(title + " " + artist) }, 200, origin);
    }

    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 100) return response({ error: "Provide 1–100 chat messages." }, 400, origin);
      // Validate the full request, then retain the latest 39 conversational turns plus
      // one system instruction. Long chats must not fail merely because their history grew.
      for (const raw of body.messages) {
        const m = raw as Record<string, unknown>;
        if (!m || !["user", "assistant", "system"].includes(String(m.role)) || typeof m.content !== "string") return response({ error: "Invalid message format." }, 400, origin);
        if (m.attachments !== undefined && (!Array.isArray(m.attachments) || m.attachments.length > 4)) return response({ error: "Attach up to four image/video files per message." }, 400, origin);
        for (const a of (Array.isArray(m.attachments) ? m.attachments : []) as any[]) {
          if (a?.kind === "image") {
            if (!["image/jpeg", "image/png", "image/webp", "image/gif"].includes(a.mime_type) || typeof a.data !== "string" || a.data.length > 11_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(a.data)) return response({ error: "Invalid or oversized image attachment." }, 413, origin);
          } else if (a?.kind === "video") {
            if (!Array.isArray(a.frames) || a.frames.length < 1 || a.frames.length > 8 || a.frames.some((frame: any) => typeof frame !== "string" || frame.length > 1_000_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(frame))) return response({ error: "Invalid or oversized video frames." }, 413, origin);
          } else return response({ error: "Unsupported attachment type." }, 400, origin);
        }
      }
      const incoming = body.messages as Record<string, any>[];
      const systemMessages = incoming.filter((m) => m.role === "system").slice(0, 2);
      const conversationMessages = incoming.filter((m) => m.role !== "system").slice(-38);
      const selectedMessages = [...systemMessages, ...conversationMessages];
      const messages: any[] = [];
      for (const raw of selectedMessages) {
        const m = raw as Record<string, any>;
        messages.push({ role: String(m.role), content: m.content.slice(0, 60_000), ...(Array.isArray(m.attachments) ? { attachments: m.attachments } : {}) });
      }
      const hasAttachments = messages.some((m) => Array.isArray(m.attachments) && m.attachments.length > 0);
      const requestedProvider = typeof body.provider === "string" ? body.provider.trim().toLowerCase().replace(/[ _]+/g, "-") : "";
      // The product's default assistant is Luttapi Auto. Only explicit provider
      // choices pin a single provider; aliases from older clients resolve to auto.
      const providerAliases: Record<string, string> = {
        "chatgpt": "openai", "gpt": "openai", "claude": "anthropic",
        "google": "gemini", "google-gemini": "gemini", "groq-ai": "groq"
      };
      const normalizedProvider = providerAliases[requestedProvider] || requestedProvider;
      // Always fall back automatically unless a caller explicitly requests a
      // strict provider pin. A UI label or stale provider value must not break Auto.
      const provider = body.strict_provider === true &&
        ["openai", "gemini", "groq"].includes(normalizedProvider)
          ? normalizedProvider
          : "auto";
      const keys = configured();

      // Luttapi Auto mode: try configured providers in sequence, skip hard quota/billing
      // failures, and briefly retry temporary upstream failures.
      if (provider === "auto" || provider === "luttapi-auto") {
        const failures: { provider: string; status?: number; message: string }[] = [];
        // Prioritize the configured Groq key in Auto mode; billing/quota failures from other vendors should not block replies.
        const order = ["groq", "gemini"].filter((name) => (!hasAttachments || name === "gemini") && keys[name as keyof typeof keys]) as ("groq" | "gemini")[];
        for (const name of order) {
          const keyName = name === "openai" ? "OPENAI_API_KEY" : name === "anthropic" ? "ANTHROPIC_API_KEY" : name === "groq" ? "GROQ_API_KEY" : "GEMINI_API_KEY";
          const key = Deno.env.get(keyName);
          if (!key) { failures.push({ provider: name, message: "Not configured" }); continue; }
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              let upstream: Response;
              if (name === "groq") {
                if (hasAttachments) { failures.push({ provider: name, message: "This provider does not support image/video attachments." }); break; }
                upstream = await providerRequest("https://api.groq.com/openai/v1/chat/completions", {
                  method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                  body: JSON.stringify({ model: "openai/gpt-oss-120b", messages, max_completion_tokens: 6144 })
                });
              } else if (name === "openai") {
                const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
                const input = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: Array.isArray(m.attachments) && m.attachments.length ? openAIContent(m) : m.content }));
                upstream = await providerRequest("https://api.openai.com/v1/responses", {
                  method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                  body: JSON.stringify({ model: "gpt-6.3-astra", instructions, input, max_output_tokens: 6144, reasoning: { effort: "medium" } })
                });
              } else if (name === "anthropic") {
                const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
                const conversation = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
                if (!conversation.length) { failures.push({ provider: name, message: "No user message" }); break; }
                upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
                  method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
                  body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 6144, system, messages: conversation })
                });
              } else {
                const contents = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: geminiParts(m) }));
                const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
                if (!contents.length) { failures.push({ provider: name, message: "No user message" }); break; }
                const model = "gemini-3.5-flash-lite";
                const makeGeminiRequest = (modelName: string) => providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(modelName) + ":generateContent", {
                  method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                  body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: { maxOutputTokens: 6144 } })
                });
                upstream = await makeGeminiRequest(model);
                // Separate model-level quota fallback: a daily cap on the primary model
                // should not prevent trying Google's lightweight free-tier text model.
                if (!upstream.ok && (upstream.status === 429 || upstream.status === 503 || upstream.status === 404)) {
                  // Gemini quota/model failures fall through to Groq in the free-tier router.
                }
              }
              const data = await readJson(upstream);
              if (upstream.ok) {
                const answer = name === "openai"
                  ? extractOpenAIText(data)
                  : name === "groq"
                    ? data.choices?.[0]?.message?.content
                    : name === "anthropic"
                    ? (data.content || []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n")
                    : (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("\n");
                const text = typeof answer === "string" ? answer : Array.isArray(answer) ? answer.map((part: any) => part.text || "").join("\n") : "";
                if (text.trim()) return response({ text, provider: name, model: name === "gemini" ? "gemini-3.5-flash-lite" : "openai/gpt-oss-120b", auto_fallback: true }, 200, origin);
                failures.push({ provider: name, status: upstream.status, message: "Provider returned no text" });
                break;
              }
              const message = String(data?.error?.message || data?.message || "Provider request failed").slice(0, 250);
              failures.push({ provider: name, status: upstream.status, message });
              // Retry only transient server/overload errors. Quota and billing errors are not retryable.
              if (attempt === 0 && (upstream.status === 500 || upstream.status === 502 || upstream.status === 503 || upstream.status === 504)) {
                await new Promise((resolve) => setTimeout(resolve, 700));
                continue;
              }
              break;
            } catch (error) {
              failures.push({ provider: name, message: (error instanceof Error ? error.message : "Connection failed").slice(0, 200) });
              if (attempt === 0) { await new Promise((resolve) => setTimeout(resolve, 700)); continue; }
              break;
            }
          }
        }
        return response({
          error: "Luttapi Auto is temporarily unable to reach an available AI provider. Please try again shortly.",
          code: "ALL_PROVIDERS_UNAVAILABLE",
          retryable: true,
          provider_status: failures.map((item) => ({ provider: item.provider, status: item.status, reason: item.status === 429 ? "quota_or_rate_limit" : item.status === 402 ? "billing_or_account" : item.status === 400 ? "invalid_request_or_model" : item.status === 401 || item.status === 403 ? "authentication_or_permission" : item.status === 503 || item.status === 502 || item.status === 504 ? "temporary_unavailable" : "unavailable", detail: String(item.message || "Provider request failed").slice(0, 220) }))
        }, 503, origin);
      }

      if (provider === "openai") {
        const key = Deno.env.get("OPENAI_API_KEY");
        if (!key) return response({ error: "OpenAI is not configured. Add OPENAI_API_KEY to Supabase Edge Function secrets." }, 503, origin);
        const model = "gpt-6.3-astra";
        const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
        const input = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: Array.isArray(m.attachments) && m.attachments.length ? openAIContent(m) : m.content }));
        const upstream = await providerRequest("https://api.openai.com/v1/responses", {
          method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model, instructions, input, max_output_tokens: 4096, reasoning: { effort: "medium" } })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("OpenAI", upstream.status, data);
        const text = extractOpenAIText(data);
        if (!text) return response({ error: "OpenAI returned no text output." }, 502, origin);
        return response({ text, provider, model }, 200, origin);
      }


      if (provider === "groq") {
        if (hasAttachments) return response({ error: "The selected Groq model cannot analyze image/video attachments. Switch to Luttapi Auto, Gemini or ChatGPT." }, 400, origin);
        const key = Deno.env.get("GROQ_API_KEY");
        if (!key) return response({ error: "Groq is not configured. Add GROQ_API_KEY to Supabase Edge Function secrets." }, 503, origin);
        const model = "openai/gpt-oss-120b";
        const upstream = await providerRequest("https://api.groq.com/openai/v1/chat/completions", {
          method: "POST",
          headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages, max_completion_tokens: 4096, temperature: 0.4 })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("Groq", upstream.status, data, origin);
        const text = data.choices?.[0]?.message?.content;
        if (typeof text !== "string" || !text.trim()) return response({ error: "Groq returned no text output." }, 502, origin);
        return response({ text: text.trim(), provider, model }, 200, origin);
      }

      if (provider === "anthropic") {
        const key = Deno.env.get("ANTHROPIC_API_KEY");
        if (!key) return response({ error: "Claude is not configured. Add ANTHROPIC_API_KEY to Supabase Edge Function secrets." }, 503, origin);
        const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
        const conversation = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
        const upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
          method: "POST", headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 4096, system, messages: conversation })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("Claude", upstream.status, data);
        return response({ text: (data.content || []).filter((x: any) => x.type === "text").map((x: any) => x.text).join("\n"), provider }, 200, origin);
      }

      if (provider === "gemini") {
        const key = Deno.env.get("GEMINI_API_KEY");
        if (!key) return response({ error: "Gemini is not configured. Add GEMINI_API_KEY to Supabase Edge Function secrets." }, 503, origin);
        const contents = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: geminiParts(m) }));
        const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
        if (!contents.length) return response({ error: "Gemini needs at least one user message." }, 400, origin);
        const geminiModel = "gemini-3.5-flash-lite";
        const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(geminiModel) + ":generateContent", {
          method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: { maxOutputTokens: 4096 } })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("Gemini", upstream.status, data, origin);
        const candidate = data.candidates?.[0];
        const text = (candidate?.content?.parts || []).map((x: any) => x.text || "").join("\n").trim();
        if (!text) return response({ error: "Gemini returned no text. Finish reason: " + String(candidate?.finishReason || "unknown") }, 502, origin);
        return response({ text, provider, model: geminiModel }, 200, origin);
      }
      return response({ error: "Unsupported AI provider. Choose openai, anthropic, or gemini." }, 400, origin);
    }

    if (body.action === "image-plan") {
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 2500) : "";
      if (!prompt) return response({ error: "Enter an image prompt before planning the scene." }, 400, origin);
      const imageProvider = "gemini";
      const instruction = [
        "You are Luttapi AI Image 2.0's art director and scene-code compiler.",
        "Convert the user's idea into a detailed original image-generation blueprint. Preserve the requested medium and style; do not force photorealism when another style is requested.",
        "Return ONLY JSON with image_prompt and scene_blueprint. The blueprint must contain concept, subject, environment, composition, camera, lighting, materials_and_texture, color_grade, realism_details, originality_choices, constraints.",
        "Be specific, preserve the user's subject, avoid unintended lettering, logos and watermarks. User idea: " + prompt
      ].join("\n");
      let raw = "";
      let planner = imageProvider;
      try {
        const key = Deno.env.get(imageProvider === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY");
        if (key && imageProvider === "openai") {
          const upstream = await providerRequest("https://api.openai.com/v1/chat/completions", {
            method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
            body: JSON.stringify({ model: "gpt-6.3-astra", messages: [{ role: "system", content: "Return valid JSON only. No markdown fences." }, { role: "user", content: instruction }], max_completion_tokens: 1800, response_format: { type: "json_object" } })
          });
          const data = await readJson(upstream);
          if (upstream.ok) raw = data.choices?.[0]?.message?.content || "";
        } else if (key) {
          const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.5-flash-lite:generateContent", {
            method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
            body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: instruction }] }], generationConfig: { responseMimeType: "application/json", responseModalities: ["TEXT"], temperature: 0.7, maxOutputTokens: 1800 } })
          });
          const data = await readJson(upstream);
          if (upstream.ok) raw = (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("");
        }
      } catch (_error) { raw = ""; }
      try {
        const cleaned = raw.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
        const plan = JSON.parse(cleaned);
        if (typeof plan.image_prompt !== "string" || !plan.image_prompt.trim() || !plan.scene_blueprint || typeof plan.scene_blueprint !== "object") throw new Error("Invalid planner response");
        return response({ image_prompt: plan.image_prompt.trim().slice(0, 7000), scene_code: JSON.stringify(plan.scene_blueprint, null, 2), provider: planner, planner_model: "gemini-3.5-flash-lite", planner_mode: "ai" }, 200, origin);
      } catch (_error) {
        const blueprint = {
          concept: prompt,
          subject: prompt,
          environment: "Create a coherent setting that directly supports the requested subject and scene.",
          composition: "Clear focal hierarchy, intentional framing, balanced negative space, natural perspective.",
          camera: "Choose a viewpoint and focal length appropriate to the subject; maintain consistent scale and geometry.",
          lighting: "Physically plausible key light, fill, ambient bounce and contact shadows appropriate to the scene.",
          materials_and_texture: "Detailed, believable surface response, fine texture, realistic reflections and material-specific highlights.",
          color_grade: "Harmonious colors faithful to the user's requested mood and style.",
          realism_details: "Consistent anatomy and object geometry, natural depth, believable environmental interaction, fine details without oversharpening.",
          originality_choices: "Create a new composition and arrangement; do not imitate a specific existing image.",
          constraints: "Preserve the user's subject and requested style. Avoid unintended text, logos, watermarks, distortions and visual clutter."
        };
        const imagePrompt = prompt + ". Original composition, carefully controlled perspective, coherent lighting, detailed textures, natural shadows, clear focal subject. Preserve the requested art style and do not add unwanted text, logos or watermarks.";
        return response({ image_prompt: imagePrompt.slice(0, 7000), scene_code: JSON.stringify(blueprint, null, 2), provider: "Luttapi Local Scene Compiler", planner_model: "local-scene-codec-v1", planner_mode: "local-codec" }, 200, origin);
      }
    }

    if (body.action === "image") {
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 7000) : "";
      if (!prompt) return response({ error: "Enter an image prompt." }, 400, origin);
      const selected = body.provider === "flux" ? "flux" : "free";
      try {
        const image = selected === "flux"
          ? await fluxFreeImage(prompt, String(body.aspect_ratio || "1:1"))
          : await classicFreeImage(prompt, String(body.aspect_ratio || "1:1"));
        return response(image, 200, origin);
      } catch (error) {
        const detail = String(error instanceof Error ? error.message : "Image service unavailable").slice(0, 300);
        return response({
          error: selected === "flux" ? detail : "The free hosted image service is temporarily unavailable or rate-limited. Please retry later.",
          code: selected === "flux" ? "FLUX_IMAGE_PROVIDER_UNAVAILABLE" : "FREE_IMAGE_PROVIDER_UNAVAILABLE",
          retryable: true,
          provider_status: [{ provider: selected === "flux" ? "Pollinations Flux.1 Schnell" : "Pollinations Classic", detail }]
        }, 503, origin);
      }
    }

    if (body.action === "video") {
      return response({
        error: "Hosted video generation is not included in the free-only build because the available dependable video-generation API requires paid or trial-backed usage. The browser-based Video Editing Studio remains available for editing files you provide.",
        code: "VIDEO_GENERATION_NOT_AVAILABLE_ON_FREE_TIER"
      }, 503, origin);
    }

    if (body.action === "video-status") {
      return response({ error: "Video generation tasks are unavailable in the free-only build.", code: "VIDEO_GENERATION_NOT_AVAILABLE_ON_FREE_TIER" }, 503, origin);
    }
    return response({ error: "Unsupported action. Use health, chat, image, video, video-status, media-search, or music-recognize." }, 400, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown server error";
    const isTimeout = message.includes("aborted") || message.includes("AbortError");
    return response({ error: isTimeout ? "The AI provider timed out. Please retry." : "Luttapi server error: " + message.slice(0, 500) }, isTimeout ? 504 : 502, origin);
  }
});