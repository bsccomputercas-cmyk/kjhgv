import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const allowedOrigins = new Set([
  "https://bsccomputercas-cmyk.github.io",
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
async function classicFreeImage(prompt: string, aspectRatio: string) {
  const dimensions = aspectRatio === "16:9" ? [768, 432] : aspectRatio === "9:16" ? [432, 768] : [768, 768];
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
  return { image: bytesToBase64(bytes), mime_type: mime, provider: "Pollinations Classic", model: "sana", auto_fallback: true, quality_note: "Free classic endpoint; 768px maximum and provider-side per-IP throttling applies." };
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
const requestWindows = new Map<string, number[]>();
const ratePolicies: Record<string, { limit: number; windowMs: number }> = {
  "media-search": { limit: 60, windowMs: 60_000 },
  "music-recognize": { limit: 10, windowMs: 60_000 },
  // Generous per-IP safeguards for a public guest app. These are abuse controls,
  // not credit counters; actual provider billing and quotas remain provider-managed.
  chat: { limit: 600, windowMs: 60_000 },
  "image-plan": { limit: 120, windowMs: 60_000 },
  "video-plan": { limit: 20, windowMs: 60_000 },
  image: { limit: 30, windowMs: 15 * 60_000 },
  video: { limit: 4, windowMs: 60 * 60_000 },
  "video-status": { limit: 120, windowMs: 60_000 },
  "provider-test": { limit: 3, windowMs: 5 * 60_000 },
  "publish-site": { limit: 5, windowMs: 24 * 60 * 60_000 }
};
function guestRateLimit(req: Request, action: string) {
  const policy = ratePolicies[action];
  if (!policy) return null;
  const forwarded = req.headers.get("x-forwarded-for") || req.headers.get("x-real-ip") || "unknown";
  const ip = forwarded.split(",")[0].trim().slice(0, 80) || "unknown";
  const key = action + ":" + ip;
  const now = Date.now();
  const active = (requestWindows.get(key) || []).filter((time) => now - time < policy.windowMs);
  if (active.length >= policy.limit) {
    requestWindows.set(key, active);
    return response({ error: "Guest usage is temporarily rate-limited to protect the shared AI service. Please wait and try again.", code: "GUEST_RATE_LIMITED", retry_after_seconds: Math.max(1, Math.ceil((policy.windowMs - (now - active[0])) / 1000)) }, 429, req.headers.get("origin") || "");
  }
  active.push(now);
  requestWindows.set(key, active);
  if (requestWindows.size > 5000) {
    for (const [storedKey, times] of requestWindows) if (!times.length || now - times[times.length - 1] > 60 * 60_000) requestWindows.delete(storedKey);
  }
  return null;
}

function configured() {
  return {
    openai: Boolean(Deno.env.get("OPENAI_API_KEY")),
    anthropic: Boolean(Deno.env.get("ANTHROPIC_API_KEY")),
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
          body: JSON.stringify({ model: "gpt-6.2-sol", input: "Reply with exactly: OK", max_output_tokens: 16, reasoning: { effort: "low" } })
        });
      }
    } else if (name === "anthropic") {
      upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2023-06-01", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-5", max_tokens: 256, messages: [{ role: "user", content: "Reply with exactly: OK" }] })
      });
    } else {
      upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", {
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
      return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: Object.values(providers).some(Boolean), image: providers.gemini || providers.openai, videoRendering: providers.gemini, browserVoice: true, musicRecognition: Boolean(Deno.env.get("AUDD_API_TOKEN")), mediaSearch: true, freeHosting: Boolean(Deno.env.get("GITHUB_TOKEN")) } }, 200, origin);
    }
    return response({ error: "Use ?action=health for status, or POST for AI requests." }, 405, origin);
  }
  if (req.method !== "POST") return response({ error: "Use POST." }, 405, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return response({ error: "Invalid JSON request body." }, 400, origin); }

  if (body.action === "health") {
    const providers = configured();
    return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: Object.values(providers).some(Boolean), image: providers.gemini || providers.openai, videoRendering: providers.gemini, browserVoice: true, freeHosting: Boolean(Deno.env.get("GITHUB_TOKEN")) } }, 200, origin);
  }

  const limited = guestRateLimit(req, String(body.action || ""));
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
    for (const name of ["openai", "anthropic", "gemini", "groq"] as const) tests.push(await testProvider(name));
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
      const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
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
      const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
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
      const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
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
      const token = Deno.env.get("AUDD_API_TOKEN");
      if (!token) return response({ error: "Live song recognition is ready in Luttapi, but its recognition provider is not connected yet. Add AUDD_API_TOKEN in Supabase Edge Function secrets to enable worldwide catalogue matching." }, 503, origin);
      const audio = body.audio && typeof body.audio === "object" ? body.audio as Record<string, unknown> : {};
      const encoded = typeof audio.data === "string" ? audio.data : "";
      if (!encoded || encoded.length > 5_600_000 || !/^[A-Za-z0-9+/]+={0,2}$/.test(encoded)) return response({ error: "Provide a recorded audio sample under 4 MB." }, 413, origin);
      let bytes: Uint8Array;
      try { bytes = Uint8Array.from(atob(encoded), (char) => char.charCodeAt(0)); } catch { return response({ error: "The audio sample encoding is invalid." }, 400, origin); }
      if (!bytes.length || bytes.length > 4 * 1024 * 1024) return response({ error: "The audio sample is empty or exceeds 4 MB." }, 413, origin);
      const form = new FormData(); form.append("api_token", token); form.append("return", "spotify,apple_music"); form.append("file", new Blob([bytes], { type: "audio/wav" }), "luttapi-live-sample.wav");
      const upstream = await providerRequest("https://api.audd.io/", { method: "POST", body: form }); const data = await readJson(upstream);
      if (!upstream.ok || data.status === "error") return response({ error: String(data.error?.error_message || data.error?.message || "Music recognition provider rejected the audio sample.").slice(0, 350) }, upstream.ok ? 502 : upstream.status, origin);
      return response({ result: data.result || null, provider: "AudD", matched: Boolean(data.result?.title) }, 200, origin);
    }

    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 100) return response({ error: "Provide 1–100 chat messages." }, 400, origin);
      // Validate the full request, then retain the latest 39 conversational turns plus
      // one system instruction. Long chats must not fail merely because their history grew.
      for (const raw of body.messages) {
        const m = raw as Record<string, unknown>;
        if (!m || !["user", "assistant", "system"].includes(String(m.role)) || typeof m.content !== "string") return response({ error: "Invalid message format." }, 400, origin);
      }
      const incoming = body.messages as Record<string, unknown>[];
      const systemMessages = incoming.filter((m) => m.role === "system").slice(0, 2);
      const conversationMessages = incoming.filter((m) => m.role !== "system").slice(-38);
      const selectedMessages = [...systemMessages, ...conversationMessages];
      const messages: { role: string; content: string }[] = [];
      for (const raw of selectedMessages) {
        const m = raw as Record<string, unknown>;
        if (!m || !["user", "assistant", "system"].includes(String(m.role)) || typeof m.content !== "string") return response({ error: "Invalid message format." }, 400, origin);
        messages.push({ role: String(m.role), content: m.content.slice(0, 60_000) });
      }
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
        ["openai", "anthropic", "gemini", "groq"].includes(normalizedProvider)
          ? normalizedProvider
          : "auto";
      const keys = configured();

      // Luttapi Auto mode: try configured providers in sequence, skip hard quota/billing
      // failures, and briefly retry temporary upstream failures.
      if (provider === "auto" || provider === "luttapi-auto") {
        const failures: { provider: string; status?: number; message: string }[] = [];
        // Prioritize the configured Groq key in Auto mode; billing/quota failures from other vendors should not block replies.
        const preferred = ["openai", "gemini", "anthropic", "groq"].find((name) => keys[name as keyof typeof keys]) || "openai";
        const order = [preferred, ...(["openai", "gemini", "anthropic", "groq"].filter((name) => name !== preferred))] as const;
        for (const name of order) {
          const keyName = name === "openai" ? "OPENAI_API_KEY" : name === "anthropic" ? "ANTHROPIC_API_KEY" : name === "groq" ? "GROQ_API_KEY" : "GEMINI_API_KEY";
          const key = Deno.env.get(keyName);
          if (!key) { failures.push({ provider: name, message: "Not configured" }); continue; }
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              let upstream: Response;
              if (name === "groq") {
                upstream = await providerRequest("https://api.groq.com/openai/v1/chat/completions", {
                  method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                  body: JSON.stringify({ model: "openai/gpt-oss-120b", messages, max_completion_tokens: 6144 })
                });
              } else if (name === "openai") {
                const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
                const input = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
                upstream = await providerRequest("https://api.openai.com/v1/responses", {
                  method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                  body: JSON.stringify({ model: "gpt-6.2-sol", instructions, input, max_output_tokens: 6144, reasoning: { effort: "medium" } })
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
                const contents = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
                const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
                if (!contents.length) { failures.push({ provider: name, message: "No user message" }); break; }
                const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
                const makeGeminiRequest = (modelName: string) => providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(modelName) + ":generateContent", {
                  method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                  body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: { maxOutputTokens: 6144 } })
                });
                upstream = await makeGeminiRequest(model);
                // Separate model-level quota fallback: a daily cap on the primary model
                // should not prevent trying Google's lightweight free-tier text model.
                if (!upstream.ok && (upstream.status === 429 || upstream.status === 503 || upstream.status === 404)) {
                  const fallbackModel = "gemini-3.5-flash-lite";
                  const fallbackResponse = await makeGeminiRequest(fallbackModel);
                  if (fallbackResponse.ok) {
                    upstream = fallbackResponse;
                    (body as any).__geminiFallbackModel = fallbackModel;
                  }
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
                if (text.trim()) return response({ text, provider: name, model: name === "gemini" ? ((body as any).__geminiFallbackModel || Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash") : undefined, auto_fallback: true }, 200, origin);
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
        const model = "gpt-6.2-sol";
        const instructions = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
        const input = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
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
        const contents = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
        const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
        if (!contents.length) return response({ error: "Gemini needs at least one user message." }, 400, origin);
        const geminiModel = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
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
      const imageProvider = body.provider === "openai" ? "openai" : "gemini";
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
            body: JSON.stringify({ model: "gpt-6.2-sol", messages: [{ role: "system", content: "Return valid JSON only. No markdown fences." }, { role: "user", content: instruction }], max_completion_tokens: 1800, response_format: { type: "json_object" } })
          });
          const data = await readJson(upstream);
          if (upstream.ok) raw = data.choices?.[0]?.message?.content || "";
        } else if (key) {
          const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", {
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
        return response({ image_prompt: plan.image_prompt.trim().slice(0, 7000), scene_code: JSON.stringify(plan.scene_blueprint, null, 2), provider: planner, planner_model: planner === "openai" ? "gpt-6.2-sol" : "gemini-3.8-flash", planner_mode: "ai" }, 200, origin);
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

      // Luttapi does not impose an app-level image-credit counter. Provider quotas,
      // billing, safety policies and account limits still apply.
      const preferred = body.provider === "openai" ? "openai" : body.provider === "gemini" ? "gemini" : "gemini";
      const order = preferred === "gemini" ? ["gemini", "openai"] as const : ["openai", "gemini"] as const;
      const failures: { provider: string; status?: number; reason: string; message?: string }[] = []

      for (const name of order) {
        const key = Deno.env.get(name === "openai" ? "OPENAI_API_KEY" : "GEMINI_API_KEY");
        if (!key) {
          failures.push({ provider: name, reason: "not_configured" });
          continue;
        }

        for (let attempt = 0; attempt < 2; attempt++) {
          try {
            let upstream: Response;
            let model: string;
            let data: any;

            if (name === "openai") {
              model = Deno.env.get("OPENAI_IMAGE_MODEL") || "gpt-image-2.6-flare";
              upstream = await providerRequest("https://api.openai.com/v1/images/generations", {
                method: "POST",
                headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                body: JSON.stringify({ model, prompt, size: body.aspect_ratio === "16:9" ? "1536x864" : body.aspect_ratio === "9:16" ? "864x1536" : "1024x1024", quality: body.quality === "ultra" || body.quality === "high" ? "high" : "medium", output_format: "png", n: 1 })
              });
              data = await readJson(upstream);
              if (upstream.ok) {
                const image = data.data?.[0]?.b64_json;
                if (image) return response({ image, mime_type: "image/png", provider: name, model, auto_fallback: true }, 200, origin);
                failures.push({ provider: name, status: upstream.status, reason: "no_image_returned" });
                break;
              }
            } else {
              // Use Google's Interactions API for Nano Banana image generation.
              model = Deno.env.get("GEMINI_IMAGE_MODEL") || "gemini-3.1-flash-image";
              upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/interactions", {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                body: JSON.stringify({
                  model,
                  input: prompt,
                  response_format: {
                    type: "image",
                    mime_type: "image/png",
                    aspect_ratio: ["1:1", "16:9", "9:16"].includes(String(body.aspect_ratio)) ? body.aspect_ratio : "1:1",
                    image_size: body.quality === "high" || body.quality === "ultra" ? "2K" : "1K"
                  }
                })
              });
              data = await readJson(upstream);
              if (upstream.ok) {
                const image = data.output_image?.data || (data.steps || []).filter((step: any) => step.type === "model_output")
                  .flatMap((step: any) => step.content || []).find((part: any) => part.type === "image" && part.data)?.data;
                const imagePart = (data.steps || []).filter((step: any) => step.type === "model_output")
                  .flatMap((step: any) => step.content || []).find((part: any) => part.type === "image" && part.data);
                const mimeType = data.output_image?.mime_type || imagePart?.mime_type || "image/png";
                if (image) return response({ image, mime_type: mimeType, provider: name, model, auto_fallback: true }, 200, origin);
                failures.push({ provider: name, status: upstream.status, reason: "no_image_returned" });
                break;
              }
            }

            const status = upstream.status;
            const detail = String(data?.error?.message || data?.message || "Provider rejected the image request").slice(0, 240);
            failures.push({ provider: name, status, reason: status === 429 ? "quota_or_rate_limit" : status === 402 ? "billing_or_account" : status === 400 ? "invalid_request_or_model" : status === 401 || status === 403 ? "authentication_or_permission" : status >= 500 ? "temporary_unavailable" : "provider_error", message: detail });

            // A second attempt is useful only for transient server/overload failures.
            if (attempt === 0 && (status === 500 || status === 502 || status === 503 || status === 504)) {
              await new Promise((resolve) => setTimeout(resolve, 800));
              continue;
            }
            break;
          } catch (error) {
            failures.push({ provider: name, reason: "connection_failed", message: String(error instanceof Error ? error.message : "The provider request could not be completed.").slice(0, 240) });
            if (attempt === 0) {
              await new Promise((resolve) => setTimeout(resolve, 800));
              continue;
            }
            break;
          }
        }
      }

      try {
        const freeImage = await classicFreeImage(prompt, String(body.aspect_ratio || "1:1"));
        return response(freeImage, 200, origin);
      } catch (fallbackError) {
        failures.push({ provider: "Pollinations Classic", reason: "free_fallback_unavailable", message: String(fallbackError instanceof Error ? fallbackError.message : "Free fallback unavailable").slice(0, 200) });
      }

      return response({
        error: "Image generation is temporarily unavailable. Luttapi Auto tried its configured image providers. Please try again later or check provider API billing and quotas.",
        code: "IMAGE_PROVIDERS_UNAVAILABLE",
        retryable: true,
        provider_status: failures.map((item) => ({
          provider: item.provider,
          status: item.status,
          reason: item.reason,
          detail: String(item.message || item.reason).slice(0, 220)
        }))
      }, 503, origin);
    }

    if (body.action === "video") {
      const key = Deno.env.get("GEMINI_API_KEY");
      if (!key) return response({ error: "Gemini video generation is unavailable: GEMINI_API_KEY is not configured in Supabase Edge Function secrets." }, 503, origin);
      const prompt = typeof body.prompt === "string" ? body.prompt.trim().slice(0, 2500) : "";
      if (!prompt) return response({ error: "Enter a video prompt." }, 400, origin);
      const model = Deno.env.get("GEMINI_VIDEO_MODEL") || "gemini-omni-1.2-flash";
      const aspectRatio = body.aspect_ratio === "16:9" ? "16:9" : "9:16";
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/interactions", {
        method: "POST",
        headers: { "Content-Type": "application/json", "x-goog-api-key": key, "Api-Revision": "2026-05-20" },
        body: JSON.stringify({ model, input: prompt, background: true, store: true, stream: false, response_format: { type: "video", delivery: "inline", aspect_ratio: aspectRatio, duration: "8s", resolution: "720p" } })
      });
      const data = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini video generation", upstream.status, data, origin);
      const outputs = (data.steps || []).filter((s: any) => s.type === "model_output").flatMap((s: any) => s.content || []);
      const video = data.output_video || outputs.find((p: any) => p.type === "video" && (p.data || p.uri));
      if (video?.data) return response({ video: video.data, mime_type: video.mime_type || "video/mp4", status: "completed", provider: "gemini", model }, 200, origin);
      if (video?.uri) {
        const downloaded = await downloadGeminiVideo(video.uri, key);
        return response({ ...downloaded, status: "completed", provider: "gemini", model }, 200, origin);
      }
      if (!data.id) return response({ error: "Gemini did not return video data or a generation task. Status: " + String(data.status || "unknown") }, 502, origin);
      return response({ interaction_id: data.id, status: data.status || "in_progress", provider: "gemini", model }, 202, origin);
    }

    if (body.action === "video-status") {
      const key = Deno.env.get("GEMINI_API_KEY");
      const id = typeof body.interaction_id === "string" ? body.interaction_id : "";
      if (!key) return response({ error: "Gemini video generation is unavailable: GEMINI_API_KEY is not configured." }, 503, origin);
      if (!/^v1_[A-Za-z0-9_-]+$/.test(id)) return response({ error: "Invalid video task ID." }, 400, origin);
      const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/interactions/" + encodeURIComponent(id), {
        method: "GET", headers: { "x-goog-api-key": key, "Api-Revision": "2026-05-20" }
      });
      const data = await readJson(upstream);
      if (!upstream.ok) return providerError("Gemini video status", upstream.status, data, origin);
      const outputs = (data.steps || []).filter((s: any) => s.type === "model_output").flatMap((s: any) => s.content || []);
      const video = data.output_video || outputs.find((p: any) => p.type === "video" && (p.data || p.uri));
      if (video?.data) return response({ status: data.status || "completed", video: video.data, mime_type: video.mime_type || "video/mp4", error: null }, 200, origin);
      if (video?.uri) {
        const downloaded = await downloadGeminiVideo(video.uri, key);
        return response({ status: data.status || "completed", ...downloaded, error: null }, 200, origin);
      }
      const providerFailure = data.error?.message || data.errors?.[0]?.message || null;
      if (data.status === "failed" || data.status === "cancelled") {
        return response({ status: data.status, video: null, error: providerFailure || "Gemini video generation did not complete." }, 200, origin);
      }
      if (data.status === "completed") {
        return response({ status: "completed", video: null, error: "Gemini marked the video complete but returned no downloadable video data." }, 200, origin);
      }
      return response({ status: data.status || "in_progress", video: null, video_uri: null, mime_type: "video/mp4", error: providerFailure }, 200, origin);
    }
    return response({ error: "Unsupported action. Use health, chat, image, video, video-status, media-search, or music-recognize." }, 400, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown server error";
    const isTimeout = message.includes("aborted") || message.includes("AbortError");
    return response({ error: isTimeout ? "The AI provider timed out. Please retry." : "Luttapi server error: " + message.slice(0, 500) }, isTimeout ? 504 : 502, origin);
  }
});