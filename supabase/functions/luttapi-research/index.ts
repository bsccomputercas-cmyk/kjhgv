import "jsr:@supabase/functions-js/edge-runtime.d.ts";

const allowedOrigins = new Set([
  "https://bsccomputercas-cmyk.github.io",
  "https://luttapi-ai.onrender.com",
  "http://localhost:5173",
  "http://127.0.0.1:5500"
]);
const cors = {
  "Access-Control-Allow-Origin": "https://bsccomputercas-cmyk.github.io",
  "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-client-info",
  "Access-Control-Allow-Methods": "POST, OPTIONS",
  "Access-Control-Max-Age": "86400",
  "Vary": "Origin"
};
function reply(data: unknown, status: number, origin: string) {
  return new Response(JSON.stringify(data), {
    status,
    headers: {
      ...cors,
      ...(allowedOrigins.has(origin) ? { "Access-Control-Allow-Origin": origin } : {}),
      "Content-Type": "application/json",
      "Cache-Control": "no-store"
    }
  });
}
const clean = (value: string) => value
  .replace(/<[^>]*>/g, " ")
  .replace(/&amp;/g, "&")
  .replace(/&quot;/g, '"')
  .replace(/&#39;|&#x27;/g, "'")
  .replace(/&lt;/g, "<")
  .replace(/&gt;/g, ">")
  .replace(/\s+/g, " ")
  .trim();

Deno.serve(async (req: Request) => {
  const origin = req.headers.get("origin") || "";
  if (origin && !allowedOrigins.has(origin)) return reply({ error: "Origin not allowed." }, 403, "");
  if (req.method === "OPTIONS") {
    return new Response("ok", {
      headers: { ...cors, ...(allowedOrigins.has(origin) ? { "Access-Control-Allow-Origin": origin } : {}) }
    });
  }
  if (req.method !== "POST") return reply({ error: "Use POST." }, 405, origin);

  try {
    const body = await req.json();
    const query = typeof body.query === "string" ? body.query.trim().slice(0, 450) : "";
    if (!query) return reply({ error: "Enter a search query." }, 400, origin);

    const upstream = await fetch("https://html.duckduckgo.com/html/?q=" + encodeURIComponent(query), {
      headers: {
        "User-Agent": "Mozilla/5.0 (compatible; LuttapiResearch/2.0)",
        "Accept": "text/html"
      },
      signal: AbortSignal.timeout(20000)
    });
    if (!upstream.ok) {
      return reply({ error: "The web search provider returned HTTP " + upstream.status + ".", results: [] }, 502, origin);
    }

    const html = await upstream.text();
    const blocks = html.split(/class="result\b/).slice(1, 16);
    const results: { title: string; url: string; snippet: string }[] = [];
    const seen = new Set<string>();

    for (const block of blocks) {
      const match =
        block.match(/<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/i) ||
        block.match(/<a[^>]*href="([^"]+)"[^>]*class="result__a"[^>]*>([\s\S]*?)<\/a>/i);
      if (!match) continue;

      let url = match[1].replace(/&amp;/g, "&");
      const redirect = url.match(/[?&]uddg=([^&]+)/);
      if (redirect) {
        try { url = decodeURIComponent(redirect[1]); } catch { /* keep original URL */ }
      }
      if (!/^https?:\/\//i.test(url) || seen.has(url)) continue;
      seen.add(url);

      const snippetMatch = block.match(/class="result__snippet"[^>]*>([\s\S]*?)<\/[^>]+>/i);
      results.push({
        title: clean(match[2]),
        url,
        snippet: snippetMatch ? clean(snippetMatch[1]) : ""
      });
      if (results.length >= 10) break;
    }

    if (!results.length) {
      return reply({
        ok: false,
        query,
        searched_at: new Date().toISOString(),
        results: [],
        error: "The search provider returned no readable results. Try a more specific query."
      }, 200, origin);
    }

    return reply({
      ok: true,
      query,
      searched_at: new Date().toISOString(),
      search_provider: "DuckDuckGo",
      result_count: results.length,
      results
    }, 200, origin);
  } catch (error) {
    return reply({
      error: error instanceof Error ? error.message : "Search failed.",
      results: []
    }, 502, origin);
  }
});