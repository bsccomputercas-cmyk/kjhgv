(()=>{"use strict";
const $=id=>document.getElementById(id);
const panel=$("mediaDownloaderPanel"),workspace=$("toolWorkspace"),status=$("mediaDownloadStatus"),result=$("mediaDownloadResult");
let currentUrl="",activeController=null;
const MAX_BYTES=250*1024*1024;
function say(message){if(status)status.textContent=message}
function clearResult(){if(currentUrl){URL.revokeObjectURL(currentUrl);currentUrl=""}if(result)result.hidden=true}
function safeName(name,fallback){return String(name||fallback||"media-file").replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,180)||"media-file"}
function showBlob(blob,name,source){clearResult();currentUrl=URL.createObjectURL(blob);$("mediaFileName").textContent=name;$("mediaFileInfo").textContent=(blob.type||"Unknown media type")+" · "+(blob.size/1024/1024).toFixed(2)+" MB · "+source;const a=$("mediaDownloadLink");a.href=currentUrl;a.download=name;const host=$("mediaPreviewHost");if(host){host.replaceChildren();const isVideo=blob.type.startsWith("video/")||/\.(mp4|m4v|webm|mov|avi)$/i.test(name);const player=document.createElement(isVideo?"video":"audio");player.controls=true;player.preload="metadata";player.src=currentUrl;player.style.cssText="display:block;width:min(100%,480px);max-height:260px;margin-top:10px";host.append(player)}result.hidden=false;say("Media retrieved successfully. Preview it here or select Download file.");}
function openPanel(){if(!workspace||!panel)return;workspace.hidden=false;panel.hidden=false;
["imageProviderRow","settingsPanel","reminderPanel","videoEditorPanel","toolPrompt","toolActions","toolOutput","imageBlueprintPanel","toolImage"].forEach(id=>{const el=$(id);if(el)el.hidden=true});
$("toolTitle").textContent="Music & Video Downloader";$("toolEyebrow").textContent="SAVE AUTHORIZED MEDIA";$("toolDescription").textContent="Download direct media files you own or are authorized to save.";document.querySelectorAll(".bottom-nav .nav-tool").forEach(b=>b.classList.toggle("active",b.dataset.tool==="downloader"));panel.scrollIntoView({behavior:"smooth",block:"start"});}
async function downloadFromUrl(){const field=$("mediaDownloadUrl"),raw=field?.value.trim();if(!raw){say("Paste a direct media-file URL first.");field?.focus();return}let url;try{url=new URL(raw);if(!["http:","https:"].includes(url.protocol))throw new Error("Use an HTTP or HTTPS link.")}catch(e){say(e.message==="Use an HTTP or HTTPS link."?e.message:"Enter a valid HTTP or HTTPS media URL.");return}
if(activeController)activeController.abort();clearResult();activeController=new AbortController();const button=$("mediaFetchUrl");if(button){button.disabled=true;button.textContent="Downloading…"}say("Connecting to the media source…");
try{const response=await fetch(url.href,{method:"GET",mode:"cors",credentials:"omit",signal:activeController.signal});if(!response.ok)throw new Error("The source returned HTTP "+response.status+".");const length=Number(response.headers.get("content-length")||0);if(length>MAX_BYTES)throw new Error("This file exceeds the 250 MB limit.");const type=(response.headers.get("content-type")||"").split(";")[0].trim().toLowerCase();const pathName=decodeURIComponent(url.pathname.split("/").pop()||"");let filename=pathName;
const disposition=response.headers.get("content-disposition")||"";const match=disposition.match(/filename\*?=(?:UTF-8''|")?([^";]+)/i);if(match)filename=decodeURIComponent(match[1].replace(/"/g,"").trim());
const extensionOK=/\.(mp3|m4a|wav|ogg|flac|aac|mp4|m4v|webm|mov|avi)$/i.test(filename);
if(!(type.startsWith("audio/")||type.startsWith("video/")||extensionOK))throw new Error("That URL does not appear to point directly to an audio or video file. Paste a direct .mp3, .mp4 or other supported media-file link.");
say("Downloading media data…");const blob=await response.blob();if(!blob.size)throw new Error("The source returned an empty file.");if(blob.size>MAX_BYTES)throw new Error("This file exceeds the 250 MB limit.");const finalType=blob.type||type;if(!(finalType.startsWith("audio/")||finalType.startsWith("video/")||extensionOK))throw new Error("The response is not a supported audio or video file.");if(!/\.[a-z0-9]{2,5}$/i.test(filename)){const ext=(finalType.split("/")[1]||"").replace("mpeg","mp3").replace("quicktime","mov");filename="luttapi-media."+(ext||"bin")}showBlob(blob,safeName(filename,"luttapi-media"),"downloaded from URL");
}catch(error){if(error.name==="AbortError")say("Download cancelled.");else if(error instanceof TypeError)say("The browser could not access this URL. The server may block cross-origin downloads (CORS), or the link may require login. Try a direct media link from a server that permits browser access.");else say(error.message||"Could not download this media file.");}
finally{activeController=null;if(button){button.disabled=false;button.textContent="Download from URL"}}
}
document.querySelector('.bottom-nav [data-tool="downloader"]')?.addEventListener("click",openPanel);
$("mediaFetchUrl")?.addEventListener("click",downloadFromUrl);
$("mediaDownloadUrl")?.addEventListener("keydown",event=>{if(event.key==="Enter"){event.preventDefault();downloadFromUrl()}});
$("mediaDownloadLink")?.addEventListener("click",()=>{setTimeout(()=>say("Download started. Your browser controls where the file is saved."),100)});
window.addEventListener("beforeunload",()=>{if(activeController)activeController.abort();clearResult()});
})();