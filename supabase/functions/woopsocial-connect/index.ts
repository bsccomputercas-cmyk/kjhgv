import "jsr:@supabase/functions-js/edge-runtime.d.ts";
import { createClient } from "https://esm.sh/@supabase/supabase-js@2.49.1";
const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE_KEY = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const APP_URL = "https://bsccomputercas-cmyk.github.io/kjhgv/";
const APP_ORIGIN = new URL(APP_URL).origin;
const CALLBACK = SUPABASE_URL + "/functions/v1/woopsocial-connect?action=callback";
const admin = createClient(SUPABASE_URL, SERVICE_KEY, {auth:{persistSession:false}});
function out(data:unknown,status=200){return new Response(JSON.stringify(data),{status,headers:{"Content-Type":"application/json","Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"GET,POST,OPTIONS"}})}
function required(n:string){const v=Deno.env.get(n);if(!v)throw new Error("Server setup incomplete: add "+n+" to Supabase Edge Function secrets.");return v}
async function userFor(req:Request){const t=req.headers.get("Authorization")?.replace(/^Bearer\s+/i,"");if(!t)return null;const {data,error}=await admin.auth.getUser(t);return error?null:data.user}
function keyBytes(){const b=Uint8Array.from(atob(required("INSTAGRAM_TOKEN_ENCRYPTION_KEY")),c=>c.charCodeAt(0));if(b.length!==32)throw new Error("INSTAGRAM_TOKEN_ENCRYPTION_KEY must be base64-encoded 32 random bytes.");return b}
async function encrypt(s:string){const k=await crypto.subtle.importKey("raw",keyBytes(),"AES-GCM",false,["encrypt"]);const iv=crypto.getRandomValues(new Uint8Array(12));const c=await crypto.subtle.encrypt({name:"AES-GCM",iv},k,new TextEncoder().encode(s));const p=new Uint8Array(12+c.byteLength);p.set(iv);p.set(new Uint8Array(c),12);return btoa(String.fromCharCode(...p))}
async function decrypt(s:string){const p=Uint8Array.from(atob(s),c=>c.charCodeAt(0));const k=await crypto.subtle.importKey("raw",keyBytes(),"AES-GCM",false,["decrypt"]);const c=await crypto.subtle.decrypt({name:"AES-GCM",iv:p.slice(0,12)},k,p.slice(12));return new TextDecoder().decode(c)}
async function api(key:string,path:string,init:RequestInit={}){const r=await fetch("https://api.woopsocial.com/v1"+path,{...init,headers:{Authorization:"Bearer "+key,...(init.headers||{})}});const d=await r.json().catch(()=>({}));if(!r.ok)throw new Error(d.message||d.error||"WoopSocial API error ("+r.status+")");return d}
async function getConn(uid:string){const {data,error}=await admin.from("woopsocial_connections").select("*").eq("user_id",uid).maybeSingle();if(error)throw error;if(!data)throw new Error("Connect WoopSocial first.");return {row:data,key:await decrypt(data.encrypted_api_key)}}
Deno.serve(async(req:Request)=>{
 if(req.method==="OPTIONS")return new Response("ok",{headers:{"Access-Control-Allow-Origin":"*","Access-Control-Allow-Headers":"authorization, apikey, content-type","Access-Control-Allow-Methods":"GET,POST,OPTIONS"}});
 const url=new URL(req.url);const action=url.searchParams.get("action")||"";
 try{
  if(action==="callback"){
   const state=url.searchParams.get("state")||"";
   const {data:saved,error}=await admin.from("woopsocial_oauth_states").select("*").eq("state",state).maybeSingle();
   if(error||!saved||new Date(saved.expires_at).getTime()<Date.now())return Response.redirect(APP_URL+"?woopsocial=error",302);
   await admin.from("woopsocial_oauth_states").delete().eq("state",state);
   if(url.searchParams.get("status")!=="success")return Response.redirect(APP_URL+"?woopsocial=error",302);
   const {data:conn,error:ce}=await admin.from("woopsocial_connections").select("encrypted_api_key").eq("user_id",saved.user_id).single();if(ce||!conn)throw new Error("WoopSocial connection settings were not found.");
   const key=await decrypt(conn.encrypted_api_key);
   const accounts=await api(key,"/social-accounts?projectId="+encodeURIComponent(saved.project_id));
   const list=Array.isArray(accounts)?accounts:(accounts.data||accounts.socialAccounts||[]);
   const chosen=list.find((a:any)=>a.platform==="INSTAGRAM"&&(!url.searchParams.get("socialAccountIds")||url.searchParams.get("socialAccountIds")!.split(",").includes(a.id)));
   if(!chosen)throw new Error("Instagram account authorization completed, but no connected Instagram account was returned. Check the account in WoopSocial.");
   const {error:up}=await admin.from("woopsocial_connections").update({social_account_id:chosen.id,username:chosen.username||chosen.name||null,connected_at:new Date().toISOString(),updated_at:new Date().toISOString()}).eq("user_id",saved.user_id);if(up)throw up;
   return Response.redirect(APP_URL+"?woopsocial=connected",302);
  }
  const user=await userFor(req);if(!user)return out({error:"Please sign in to Luttapi first."},401);
  if(action==="configure"){
   const body=await req.json();const key=String(body.api_key||"").trim();if(key.length<12||key.length>500) return out({error:"Enter a valid WoopSocial API key."},400);
   const me=await api(key,"/me");
   let projects=await api(key,"/projects");projects=Array.isArray(projects)?projects:(projects.data||projects.projects||[]);
   let project=projects.find((p:any)=>p.name==="Luttapi AI");
   if(!project)project=await api(key,"/projects",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({name:"Luttapi AI"})});
   const projectId=project.id||project.project?.id;if(!projectId)throw new Error("WoopSocial did not return a project ID.");
   const {error}=await admin.from("woopsocial_connections").upsert({user_id:user.id,encrypted_api_key:await encrypt(key),project_id:projectId,updated_at:new Date().toISOString()});
   if(error)throw error;
   return out({configured:true,project_id:projectId,account:me?.name||me?.email||"WoopSocial account"});
  }
  if(action==="connect"){
   const {row,key}=await getConn(user.id);
   const state=Array.from(crypto.getRandomValues(new Uint8Array(24))).map(x=>x.toString(16).padStart(2,"0")).join("");
   const {error}=await admin.from("woopsocial_oauth_states").insert({state,user_id:user.id,project_id:row.project_id,expires_at:new Date(Date.now()+15*60*1000).toISOString()});if(error)throw error;
   const result=await api(key,"/social-accounts/authorization-url",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({projectId:row.project_id,platform:"INSTAGRAM",redirectUrl:CALLBACK+"&state="+state})});
   return out({url:result.url||result.authUrl});
  }
  if(action==="status"){
   const {data:row,error}=await admin.from("woopsocial_connections").select("project_id,social_account_id,username").eq("user_id",user.id).maybeSingle();if(error)throw error;
   let jobs=[];if(row?.social_account_id){const q=await admin.from("woopsocial_reel_jobs").select("id,caption,scheduled_at,status,provider_post_id").eq("user_id",user.id).order("scheduled_at",{ascending:false}).limit(20);if(q.error)throw q.error;jobs=q.data||[]}
   return out({configured:!!row,connected:!!row?.social_account_id,account:row?{username:row.username}:null,jobs});
  }
  if(action==="schedule"){
   const {row,key}=await getConn(user.id);if(!row.social_account_id)return out({error:"Connect your Instagram Creator account first."},409);
   const body=await req.json();const when=new Date(body.scheduled_at);const caption=String(body.caption||"").slice(0,2200);const videoUrl=String(body.video_url||"");
   if(!Number.isFinite(when.getTime())||when.getTime()<Date.now()+60000)return out({error:"Choose a future time at least one minute from now."},400);
   const prefix=SUPABASE_URL+"/storage/v1/object/public/instagram-reels/"+user.id+"/";
   if(!videoUrl.startsWith(prefix))return out({error:"Upload the Reel to your Luttapi storage first."},400);
   const vr=await fetch(videoUrl);if(!vr.ok)throw new Error("Could not read the uploaded Reel video.");const blob=await vr.blob();if(blob.size>100*1024*1024)throw new Error("WoopSocial direct media upload supports videos up to 100 MB. Choose a smaller video.");
   const form=new FormData();form.set("file",new File([blob],"luttapi-reel.mp4",{type:blob.type||"video/mp4"}));
   const uploaded=await api(key,"/media?projectId="+encodeURIComponent(row.project_id),{method:"POST",body:form});
   const mediaId=uploaded.mediaId||uploaded.id;if(!mediaId)throw new Error("WoopSocial did not return a media ID.");
   const post=await api(key,"/posts",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({content:[{text:caption,media:[{type:"MEDIA_LIBRARY",mediaId}]}],schedule:{type:"SCHEDULE_FOR_LATER",scheduledFor:when.toISOString()},socialAccounts:[{platform:"INSTAGRAM",socialAccountId:row.social_account_id,postType:"REEL"}],autoDeleteMediaAfterPublish:true})});
   const providerId=post.id||post.post?.id;if(!providerId)throw new Error("WoopSocial did not return a scheduled post ID.");
   const {data:job,error}=await admin.from("woopsocial_reel_jobs").insert({user_id:user.id,provider_post_id:providerId,caption,scheduled_at:when.toISOString(),status:"scheduled"}).select("id,scheduled_at,status").single();if(error)throw error;
   return out({job});
  }
  if(action==="cancel"){
   const {key}=await getConn(user.id);const body=await req.json();const {data:job,error}=await admin.from("woopsocial_reel_jobs").select("*").eq("id",body.id).eq("user_id",user.id).maybeSingle();if(error)throw error;if(!job)return out({error:"Scheduled Reel not found."},404);
   await api(key,"/posts/"+encodeURIComponent(job.provider_post_id),{method:"DELETE"});
   await admin.from("woopsocial_reel_jobs").update({status:"cancelled",updated_at:new Date().toISOString()}).eq("id",job.id);return out({cancelled:true});
  }
  return out({error:"Unsupported action."},400);
 }catch(e){return out({error:e instanceof Error?e.message:"WoopSocial integration error"},500)}
});