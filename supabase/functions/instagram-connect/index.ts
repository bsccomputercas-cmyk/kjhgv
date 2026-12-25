import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const APP_URL = "https://bsccomputercas-cmyk.github.io/kjhgv/";
const APP_ORIGIN = new URL(APP_URL).origin;
const CALLBACK_URL = SUPABASE_URL + "/functions/v1/instagram-connect?action=callback";
const API_VERSION = "v25.0";

const supabaseAdmin = createClient(SUPABASE_URL, SERVICE_KEY, { auth: { persistSession: false } });

function reply(data: unknown, status = 200, headers: HeadersInit = {}) {
  return new Response(JSON.stringify(data), { status, headers: { "Content-Type": "application/json", "Access-Control-Allow-Origin": APP_ORIGIN, "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-cron-secret", "Access-Control-Allow-Methods": "GET,POST,OPTIONS", ...headers } });
}
function redirect(url: string) { return new Response(null, { status: 302, headers: { Location: url, "Cache-Control": "no-store" } }); }
function required(name: string) { const v = Deno.env.get(name); if (!v) throw new Error("Server setup incomplete: add " + name + " to Supabase Edge Function secrets."); return v; }
async function currentUser(req: Request) {
  const token = req.headers.get("Authorization")?.replace(/^Bearer\s+/i, "");
  if (!token) return null;
  const { data, error } = await supabaseAdmin.auth.getUser(token);
  return error ? null : data.user;
}
function keyBytes() {
  const raw = required("INSTAGRAM_TOKEN_ENCRYPTION_KEY");
  const binary = atob(raw);
  const bytes = new Uint8Array(binary.length);
  for (let i=0;i<binary.length;i++) bytes[i] = binary.charCodeAt(i);
  if (bytes.length !== 32) throw new Error("INSTAGRAM_TOKEN_ENCRYPTION_KEY must be base64-encoded 32 random bytes.");
  return bytes;
}
async function encryptToken(token: string) {
  const key = await crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["encrypt"]);
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const encrypted = await crypto.subtle.encrypt({ name: "AES-GCM", iv }, key, new TextEncoder().encode(token));
  const packed = new Uint8Array(iv.length + encrypted.byteLength); packed.set(iv); packed.set(new Uint8Array(encrypted), iv.length);
  return btoa(String.fromCharCode(...packed));
}
async function decryptToken(value: string) {
  const packed = Uint8Array.from(atob(value), c => c.charCodeAt(0));
  const key = await crypto.subtle.importKey("raw", keyBytes(), "AES-GCM", false, ["decrypt"]);
  const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: packed.slice(0,12) }, key, packed.slice(12));
  return new TextDecoder().decode(plain);
}
async function graph(url: string, init?: RequestInit) {
  const r = await fetch(url, init); const d = await r.json().catch(() => ({}));
  if (!r.ok || d.error) throw new Error(String(d.error?.message || d.error_description || "Instagram API request failed (" + r.status + ")").slice(0,400));
  return d;
}
async function publishDueJobs() {
  const { data: jobs, error } = await supabaseAdmin.from("instagram_reel_jobs").select("*").eq("status","scheduled").lte("scheduled_at",new Date().toISOString()).order("scheduled_at").limit(5);
  if (error) throw error;
  const results = [];
  for (const job of jobs || []) {
    const claim = await supabaseAdmin.from("instagram_reel_jobs").update({status:"processing",attempts:job.attempts+1,updated_at:new Date().toISOString()}).eq("id",job.id).eq("status","scheduled").select("id").maybeSingle();
    if (claim.error || !claim.data) continue;
    try {
      const { data: conn, error: ce } = await supabaseAdmin.from("instagram_connections").select("instagram_user_id,encrypted_access_token,token_expires_at").eq("user_id",job.user_id).single();
      if (ce || !conn) throw new Error("Instagram account is not connected.");
      let token = await decryptToken(conn.encrypted_access_token);
      if (conn.token_expires_at && new Date(conn.token_expires_at).getTime() < Date.now() + 7*24*60*60*1000) {
        const refreshed = await graph("https://graph.instagram.com/refresh_access_token?grant_type=ig_refresh_token&access_token=" + encodeURIComponent(token));
        if (refreshed.access_token) {
          token = refreshed.access_token;
          await supabaseAdmin.from("instagram_connections").update({
            encrypted_access_token: await encryptToken(token),
            token_expires_at: new Date(Date.now() + Number(refreshed.expires_in || 5184000)*1000).toISOString(),
            updated_at: new Date().toISOString()
          }).eq("user_id", job.user_id);
        }
      }
      const { data: signed, error: signedError } = await supabaseAdmin.storage.from("instagram-reels").createSignedUrl(job.video_path, 60 * 60);
      if (signedError || !signed?.signedUrl) throw new Error("Could not create a private, temporary Reel video URL.");
      const base = "https://graph.instagram.com/" + API_VERSION + "/" + conn.instagram_user_id;
      const container = await graph(base + "/media", { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({media_type:"REELS",video_url:signed.signedUrl,caption:job.caption,share_to_feed:"true",access_token:token}) });
      if (!container.id) throw new Error("Instagram did not return a Reel media container.");
      let state = "";
      for (let i=0;i<20;i++) {
        const status = await graph("https://graph.instagram.com/" + API_VERSION + "/" + container.id + "?fields=status_code,status&access_token=" + encodeURIComponent(token));
        state = status.status_code || "";
        if (state === "FINISHED") break;
        if (state === "ERROR" || state === "EXPIRED") throw new Error("Instagram Reel processing failed: " + String(status.status || state));
        await new Promise(r=>setTimeout(r,3000));
      }
      if (state !== "FINISHED") throw new Error("Instagram video is still processing; the job can be retried.");
      const published = await graph(base + "/media_publish", { method:"POST", headers:{"Content-Type":"application/x-www-form-urlencoded"}, body:new URLSearchParams({creation_id:container.id,access_token:token}) });
      let permalink = null;
      if (published.id) { try { const media = await graph("https://graph.instagram.com/" + API_VERSION + "/" + published.id + "?fields=permalink&access_token=" + encodeURIComponent(token)); permalink = media.permalink || null; } catch {} }
      await supabaseAdmin.from("instagram_reel_jobs").update({status:"published",instagram_media_id:published.id||null,permalink,error_message:null,updated_at:new Date().toISOString()}).eq("id",job.id);
      await supabaseAdmin.storage.from("instagram-reels").remove([job.video_path]);
      results.push({id:job.id,status:"published"});
    } catch (e) {
      const msg = e instanceof Error ? e.message : "Publishing failed";
      await supabaseAdmin.from("instagram_reel_jobs").update({status:job.attempts+1<3?"scheduled":"failed",error_message:msg.slice(0,500),scheduled_at:job.attempts+1<3?new Date(Date.now()+5*60*1000).toISOString():job.scheduled_at,updated_at:new Date().toISOString()}).eq("id",job.id);
      results.push({id:job.id,status:"failed",error:msg});
    }
  }
  return results;
}

Deno.serve(async (req: Request) => {
  if (req.method === "OPTIONS") return new Response("ok", { headers: { "Access-Control-Allow-Origin": APP_ORIGIN, "Access-Control-Allow-Headers": "authorization, apikey, content-type, x-cron-secret", "Access-Control-Allow-Methods": "GET,POST,OPTIONS" } });
  const url = new URL(req.url);
  const action = url.searchParams.get("action") || (await req.clone().json().catch(()=>({}))).action || "";
  try {
    if (action === "callback") {
      const code = url.searchParams.get("code");
      const state = url.searchParams.get("state");
      if (url.searchParams.has("error") || !code || !state) return redirect(APP_URL + "?instagram=error");
      const { data: saved, error: se } = await supabaseAdmin.from("instagram_oauth_states").select("user_id,expires_at").eq("state",state).single();
      await supabaseAdmin.from("instagram_oauth_states").delete().eq("state",state);
      if (se || !saved || new Date(saved.expires_at).getTime() < Date.now()) return redirect(APP_URL + "?instagram=state_error");
      const appId = required("INSTAGRAM_APP_ID"), appSecret = required("INSTAGRAM_APP_SECRET");
      const form = new FormData(); form.set("client_id",appId); form.set("client_secret",appSecret); form.set("grant_type","authorization_code"); form.set("redirect_uri",CALLBACK_URL); form.set("code",code);
      const short = await graph("https://api.instagram.com/oauth/access_token",{method:"POST",body:form});
      const long = await graph("https://graph.instagram.com/access_token?grant_type=ig_exchange_token&client_secret="+encodeURIComponent(appSecret)+"&access_token="+encodeURIComponent(short.access_token));
      const profile = await graph("https://graph.instagram.com/"+API_VERSION+"/me?fields=user_id,username&access_token="+encodeURIComponent(long.access_token||short.access_token));
      const encrypted = await encryptToken(long.access_token || short.access_token);
      const expires = new Date(Date.now() + Number(long.expires_in || 5184000)*1000).toISOString();
      const {error: upsertError} = await supabaseAdmin.from("instagram_connections").upsert({user_id:saved.user_id,instagram_user_id:String(profile.user_id||short.user_id),username:profile.username||null,encrypted_access_token:encrypted,token_expires_at:expires,updated_at:new Date().toISOString()});
      if (upsertError) throw upsertError;
      return redirect(APP_URL + "?instagram=connected");
    }
    if (action === "run-due") {
      const supplied = req.headers.get("x-cron-secret") || ""; const {data:authorized,error:authError} = await supabaseAdmin.rpc("verify_instagram_cron_secret",{p_candidate:supplied}); if (authError || authorized !== true) return reply({error:"Unauthorized"},401);
      return reply({processed:await publishDueJobs()});
    }
    const user = await currentUser(req);
    if (!user) return reply({error:"Please sign in to Luttapi first."},401);
    if (action === "login") {
      const state = Array.from(crypto.getRandomValues(new Uint8Array(32))).map(x=>x.toString(16).padStart(2,"0")).join("");
      const {error} = await supabaseAdmin.from("instagram_oauth_states").insert({state,user_id:user.id,expires_at:new Date(Date.now()+10*60*1000).toISOString()});
      if (error) throw error;
      const params = new URLSearchParams({client_id:required("INSTAGRAM_APP_ID"),redirect_uri:CALLBACK_URL,response_type:"code",scope:"instagram_business_basic,instagram_business_content_publish",state});
      return reply({url:"https://www.instagram.com/oauth/authorize?"+params.toString()});
    }
    if (action === "status") {
      const {data,error} = await supabaseAdmin.from("instagram_connections").select("username,instagram_user_id,token_expires_at").eq("user_id",user.id).maybeSingle();
      if (error) throw error;
      const {data:jobs} = await supabaseAdmin.from("instagram_reel_jobs").select("id,caption,scheduled_at,status,permalink,error_message").eq("user_id",user.id).order("scheduled_at",{ascending:false}).limit(20);
      return reply({connected:!!data,account:data?{username:data.username,token_expires_at:data.token_expires_at}:null,jobs:jobs||[]});
    }
    if (action === "schedule") {
      const body = await req.json();
      const path = typeof body.video_path==="string"?body.video_path:"";
      const caption = typeof body.caption==="string"?body.caption.slice(0,2200):"";
      const scheduled = new Date(body.scheduled_at);
      const prefix = user.id + "/";
      if (!path.startsWith(prefix) || path.split("/").some((part:string)=>!part || part==="." || part==="..")) return reply({error:"Upload the Reel to your own private Luttapi storage first."},400);
      if (!Number.isFinite(scheduled.getTime()) || scheduled.getTime() < Date.now()+60000) return reply({error:"Choose a publishing time at least one minute in the future."},400);
      const {data:conn} = await supabaseAdmin.from("instagram_connections").select("user_id").eq("user_id",user.id).maybeSingle();
      if (!conn) return reply({error:"Connect your Instagram Creator account first."},409);
      const {data,error} = await supabaseAdmin.from("instagram_reel_jobs").insert({user_id:user.id,video_path:path,video_url:body.video_url,caption,scheduled_at:scheduled.toISOString()}).select("id,scheduled_at,status").single();
      if (error) throw error;
      return reply({job:data},201);
    }
    if (action === "cancel") {
      const body = await req.json();
      const {data,error} = await supabaseAdmin.from("instagram_reel_jobs").update({status:"cancelled",updated_at:new Date().toISOString()}).eq("id",body.id).eq("user_id",user.id).eq("status","scheduled").select("id,video_path").maybeSingle();
      if (error) throw error;
      if (data?.video_path) await supabaseAdmin.storage.from("instagram-reels").remove([data.video_path]);
      return reply({cancelled:!!data});
    }
    return reply({error:"Unsupported action."},400);
  } catch (e) {
    return reply({error:e instanceof Error?e.message:"Instagram integration error"},500);
  }
});
