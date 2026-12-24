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
  chat: { limit: 120, windowMs: 60_000 },
  "image-plan": { limit: 30, windowMs: 60_000 },
  image: { limit: 12, windowMs: 15 * 60_000 },
  video: { limit: 4, windowMs: 60 * 60_000 },
  "video-status": { limit: 60, windowMs: 60_000 },
  "provider-test": { limit: 1, windowMs: 5 * 60_000 }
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
    gemini: Boolean(Deno.env.get("GEMINI_API_KEY"))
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

async function testProvider(name: "openai" | "anthropic" | "gemini") {
  const keyName = name === "openai" ? "OPENAI_API_KEY" : name === "anthropic" ? "ANTHROPIC_API_KEY" : "GEMINI_API_KEY";
  const key = Deno.env.get(keyName);
  if (!key) return { provider: name, configured: false, ok: false, error: "API key is not configured in server secrets." };
  try {
    let upstream: Response;
    if (name === "openai") {
      upstream = await providerRequest("https://api.openai.com/v1/chat/completions", {
        method: "POST",
        headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
        body: JSON.stringify({ model: "gpt-6.3-astra", messages: [{ role: "user", content: "Reply with exactly: OK" }], max_completion_tokens: 16, reasoning_effort: "low" })
      });
    } else if (name === "anthropic") {
      upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
        method: "POST",
        headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json" },
        body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 256, thinking: { type: "adaptive" }, output_config: { effort: "low" }, messages: [{ role: "user", content: "Reply with exactly: OK" }] })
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
      return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: Object.values(providers).some(Boolean), image: providers.gemini || providers.openai, videoRendering: providers.gemini, browserVoice: true } }, 200, origin);
    }
    return response({ error: "Use ?action=health for status, or POST for AI requests." }, 405, origin);
  }
  if (req.method !== "POST") return response({ error: "Use POST." }, 405, origin);

  let body: Record<string, unknown>;
  try { body = await req.json(); }
  catch { return response({ error: "Invalid JSON request body." }, 400, origin); }

  if (body.action === "health") {
    const providers = configured();
    return response({ ok: true, providers, available: Object.entries(providers).filter(([, ok]) => ok).map(([name]) => name), features: { chat: Object.values(providers).some(Boolean), image: providers.gemini || providers.openai, videoRendering: providers.gemini, browserVoice: true } }, 200, origin);
  }

  const limited = guestRateLimit(req, String(body.action || ""));
  if (limited) return limited;

  if (body.action === "provider-test") {
    const tests = [];
    for (const name of ["openai", "anthropic", "gemini"] as const) tests.push(await testProvider(name));
    return response({ ok: tests.some((test) => test.ok), tests }, 200, origin);
  }

  try {
    if (body.action === "chat") {
      if (!Array.isArray(body.messages) || body.messages.length < 1 || body.messages.length > 40) return response({ error: "Provide 1–40 chat messages." }, 400, origin);
      const messages: { role: string; content: string }[] = [];
      for (const raw of body.messages) {
        const m = raw as Record<string, unknown>;
        if (!m || !["user", "assistant", "system"].includes(String(m.role)) || typeof m.content !== "string") return response({ error: "Invalid message format." }, 400, origin);
        messages.push({ role: String(m.role), content: m.content.slice(0, 60_000) });
      }
      const requestedProvider = typeof body.provider === "string" ? body.provider.trim().toLowerCase().replace(/[ _]+/g, "-") : "";
      // The product's default assistant is Luttapi Auto. Only explicit provider
      // choices pin a single provider; aliases from older clients resolve to auto.
      const providerAliases: Record<string, string> = {
        "chatgpt": "openai", "gpt": "openai", "claude": "anthropic",
        "google": "gemini", "google-gemini": "gemini"
      };
      const normalizedProvider = providerAliases[requestedProvider] || requestedProvider;
      // Always fall back automatically unless a caller explicitly requests a
      // strict provider pin. A UI label or stale provider value must not break Auto.
      const provider = body.strict_provider === true &&
        ["openai", "anthropic", "gemini"].includes(normalizedProvider)
          ? normalizedProvider
          : "auto";
      const keys = configured();

      // Luttapi Auto mode: try configured providers in sequence, skip hard quota/billing
      // failures, and briefly retry temporary upstream failures.
      if (provider === "auto" || provider === "luttapi-auto") {
        const failures: { provider: string; status?: number; message: string }[] = [];
        const preferred = ["openai", "anthropic", "gemini"].includes(normalizedProvider) ? normalizedProvider : "gemini";
        const order = [preferred, ...(["gemini", "openai", "anthropic"].filter((name) => name !== preferred))] as const;
        for (const name of order) {
          const keyName = name === "openai" ? "OPENAI_API_KEY" : name === "anthropic" ? "ANTHROPIC_API_KEY" : "GEMINI_API_KEY";
          const key = Deno.env.get(keyName);
          if (!key) { failures.push({ provider: name, message: "Not configured" }); continue; }
          for (let attempt = 0; attempt < 2; attempt++) {
            try {
              let upstream: Response;
              if (name === "openai") {
                upstream = await providerRequest("https://api.openai.com/v1/chat/completions", {
                  method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
                  body: JSON.stringify({ model: "gpt-6.3-astra", messages, max_completion_tokens: 3000, reasoning_effort: "low" })
                });
              } else if (name === "anthropic") {
                const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
                const conversation = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
                if (!conversation.length) { failures.push({ provider: name, message: "No user message" }); break; }
                upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
                  method: "POST", headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json" },
                  body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 4096, thinking: { type: "adaptive" }, output_config: { effort: "low" }, system, messages: conversation })
                });
              } else {
                const contents = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role === "assistant" ? "model" : "user", parts: [{ text: m.content }] }));
                const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n");
                if (!contents.length) { failures.push({ provider: name, message: "No user message" }); break; }
                const model = Deno.env.get("GEMINI_MODEL") || "gemini-3.8-flash";
                upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
                  method: "POST", headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                  body: JSON.stringify({ ...(system ? { systemInstruction: { parts: [{ text: system }] } } : {}), contents, generationConfig: { maxOutputTokens: 4096 } })
                });
              }
              const data = await readJson(upstream);
              if (upstream.ok) {
                const answer = name === "openai"
                  ? data.choices?.[0]?.message?.content
                  : name === "anthropic"
                    ? (data.content || []).filter((part: any) => part.type === "text").map((part: any) => part.text).join("\n")
                    : (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("\n");
                const text = typeof answer === "string" ? answer : Array.isArray(answer) ? answer.map((part: any) => part.text || "").join("\n") : "";
                if (text.trim()) return response({ text, provider: name, auto_fallback: true }, 200, origin);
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
        const model = typeof body.model === "string" && ["gpt-6.3-astra", "gpt-6.1-terra"].includes(body.model) ? body.model : "gpt-6.3-astra";
        const upstream = await providerRequest("https://api.openai.com/v1/chat/completions", {
          method: "POST", headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model, messages, max_completion_tokens: 3000, reasoning_effort: "low" })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("OpenAI", upstream.status, data);
        const text = data.choices?.[0]?.message?.content;
        return response({ text: typeof text === "string" ? text : Array.isArray(text) ? text.map((part: any) => part.text || "").join("\n") : "", provider, model }, 200, origin);
      }

      if (provider === "anthropic") {
        const key = Deno.env.get("ANTHROPIC_API_KEY");
        if (!key) return response({ error: "Claude is not configured. Add ANTHROPIC_API_KEY to Supabase Edge Function secrets." }, 503, origin);
        const system = messages.filter((m) => m.role === "system").map((m) => m.content).join("\n") || "You are Luttapi Auto.";
        const conversation = messages.filter((m) => m.role !== "system").map((m) => ({ role: m.role, content: m.content }));
        const upstream = await providerRequest("https://api.anthropic.com/v1/messages", {
          method: "POST", headers: { "x-api-key": key, "anthropic-version": "2026-10-21", "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-5-6", max_tokens: 4096, thinking: { type: "adaptive" }, output_config: { effort: "low" }, system, messages: conversation })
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
      const imageProvider = body.provider === "openai" ? "openai" : "gemini";
      if (!prompt) return response({ error: "Enter an image prompt before planning the scene." }, 400, origin);
      const instruction = [
        "You are Luttapi Auto's image art director and scene-code compiler.",
        "Convert the user's idea into a detailed, original, production-ready image-generation blueprint. Preserve the exact visual medium and style requested (photorealistic, cinematic, anime, illustration, watercolor, 3D, vector, pixel art, etc.); never force photorealism when another style is requested.",
        "Return ONLY valid JSON with exactly these top-level keys: image_prompt (string), scene_blueprint (object).",
        "scene_blueprint must contain: concept, subject, environment, composition, camera, lighting, materials_and_texture, color_grade, realism_details, originality_choices, constraints.",
        "Be concrete and visually specific. Preserve the user's requested subject and intent. Add coherent details that make the image look like a real photograph, not generic AI art.",
        "For realistic people, specify natural anatomy, believable skin texture, hands, expression, pose, clothing fabric and environmental interaction. For stylized subjects, preserve the requested design language and intentional stylization. For objects, specify coherent geometry, materials, reflections, shadows and scale.",
        "Include camera/lens and lighting as visual cues, not claims of exact simulation. Avoid unintended text, logos, watermarks, anatomy errors, warped objects, plastic-looking surfaces, oversharpening and visual clutter. If the user explicitly requests lettering, preserve the exact supplied wording and make it legible.",
        "image_prompt must be a standalone, production-ready prompt for an image model. Do not mention code, JSON, planning, or the fact that another model will render it.",
        "User idea: " + prompt
      ].join("\n");
      let raw = "";
      if (imageProvider === "openai") {
        const key = Deno.env.get("OPENAI_API_KEY");
        if (!key) return response({ error: "OpenAI scene planning is unavailable: OPENAI_API_KEY is not configured." }, 503, origin);
        const upstream = await providerRequest("https://api.openai.com/v1/chat/completions", {
          method: "POST",
          headers: { "Authorization": "Bearer " + key, "Content-Type": "application/json" },
          body: JSON.stringify({ model: "gpt-6.3-astra", messages: [{ role: "system", content: "Return valid JSON only. No markdown fences." }, { role: "user", content: instruction }], max_completion_tokens: 1800, response_format: { type: "json_object" } })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("OpenAI scene planning", upstream.status, data, origin);
        raw = data.choices?.[0]?.message?.content || "";
      } else {
        const key = Deno.env.get("GEMINI_API_KEY");
        if (!key) return response({ error: "Gemini scene planning is unavailable: GEMINI_API_KEY is not configured." }, 503, origin);
        const upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/gemini-3.8-flash:generateContent", {
          method: "POST",
          headers: { "Content-Type": "application/json", "x-goog-api-key": key },
          body: JSON.stringify({ contents: [{ role: "user", parts: [{ text: instruction }] }], generationConfig: { responseMimeType: "application/json", responseModalities: ["TEXT"], temperature: 0.7, maxOutputTokens: 1800 } })
        });
        const data = await readJson(upstream);
        if (!upstream.ok) return providerError("Gemini scene planning", upstream.status, data, origin);
        raw = (data.candidates?.[0]?.content?.parts || []).map((part: any) => part.text || "").join("");
      }
      try {
        const cleaned = raw.trim().replace(/^\x60{3}(?:json)?\s*/i, "").replace(/\s*\x60{3}$/i, "");
        const plan = JSON.parse(cleaned);
        if (typeof plan.image_prompt !== "string" || !plan.image_prompt.trim() || !plan.scene_blueprint || typeof plan.scene_blueprint !== "object") throw new Error("The planner returned an incomplete blueprint.");
        return response({ image_prompt: plan.image_prompt.trim().slice(0, 7000), scene_code: JSON.stringify(plan.scene_blueprint, null, 2), provider: imageProvider, planner_model: imageProvider === "openai" ? "gpt-6.3-astra" : "gemini-3.8-flash" }, 200, origin);
      } catch (_error) {
        return response({ error: "Luttapi's scene planner did not return valid blueprint code. Please retry with a more specific image description.", provider: imageProvider }, 502, origin);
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
                body: JSON.stringify({ model, prompt, size: body.aspect_ratio === "16:9" ? "1536x864" : body.aspect_ratio === "9:16" ? "864x1536" : "1024x1024", quality: body.quality === "ultra" ? "max" : body.quality === "high" ? "high" : "medium", output_format: "png", n: 1 })
              });
              data = await readJson(upstream);
              if (upstream.ok) {
                const image = data.data?.[0]?.b64_json;
                if (image) return response({ image, mime_type: "image/png", provider: name, model, auto_fallback: true }, 200, origin);
                failures.push({ provider: name, status: upstream.status, reason: "no_image_returned" });
                break;
              }
            } else {
              // Gemini Developer API image generation uses generateContent.
              model = Deno.env.get("GEMINI_IMAGE_MODEL") || "gemini-3.1-flash-image";
              upstream = await providerRequest("https://generativelanguage.googleapis.com/v1beta/models/" + encodeURIComponent(model) + ":generateContent", {
                method: "POST",
                headers: { "Content-Type": "application/json", "x-goog-api-key": key },
                body: JSON.stringify({
                  contents: [{ role: "user", parts: [{ text: prompt }] }],
                  generationConfig: { responseModalities: ["TEXT", "IMAGE"], imageConfig: { aspectRatio: ["1:1", "16:9", "9:16"].includes(String(body.aspect_ratio)) ? body.aspect_ratio : "1:1", imageSize: body.quality === "high" || body.quality === "ultra" ? "2K" : "1K" } }
                })
              });
              data = await readJson(upstream);
              if (upstream.ok) {
                const candidate = data.candidates?.[0];
                const parts = candidate?.content?.parts || [];
                const imagePart = parts.find((part: any) => part.inlineData?.data || part.inline_data?.data);
                const image = imagePart?.inlineData?.data || imagePart?.inline_data?.data;
                const mimeType = imagePart?.inlineData?.mimeType || imagePart?.inline_data?.mime_type || "image/png";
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
    return response({ error: "Unsupported action. Use health, chat, image, video, or video-status." }, 400, origin);
  } catch (error) {
    const message = error instanceof Error ? error.message : "Unknown server error";
    const isTimeout = message.includes("aborted") || message.includes("AbortError");
    return response({ error: isTimeout ? "The AI provider timed out. Please retry." : "Luttapi server error: " + message.slice(0, 500) }, isTimeout ? 504 : 502, origin);
  }
});