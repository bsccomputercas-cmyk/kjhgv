(()=>{"use strict";
const $=id=>document.getElementById(id);
const panel=$("mediaDownloaderPanel"),workspace=$("toolWorkspace"),status=$("mediaDownloadStatus"),result=$("mediaDownloadResult");
let currentUrl="";
function say(message){if(status)status.textContent=message}
function clearResult(){if(currentUrl){URL.revokeObjectURL(currentUrl);currentUrl=""}if(result)result.hidden=true}
function safeName(name,fallback){return String(name||fallback||"media-file").replace(/[\\/:*?"<>|\x00-\x1f]/g,"_").slice(0,180)||"media-file"}
function showBlob(blob,name,source){clearResult();currentUrl=URL.createObjectURL(blob);$("mediaFileName").textContent=name;$("mediaFileInfo").textContent=(blob.type||"Unknown media type")+" · "+(blob.size/1024/1024).toFixed(2)+" MB · "+source;const a=$("mediaDownloadLink");a.href=currentUrl;a.download=name;const host=$("mediaPreviewHost");if(host){host.replaceChildren();const isVideo=blob.type.startsWith("video/")||/\.(mp4|m4v|webm|mov|avi)$/i.test(name);const player=document.createElement(isVideo?"video":"audio");player.controls=true;player.preload="metadata";player.src=currentUrl;player.style.cssText="display:block;width:min(100%,480px);max-height:260px;margin-top:10px";host.append(player)}result.hidden=false;say("File is ready. Preview it here or select Download file. Your browser controls the save location.");}
function openPanel(){if(!workspace||!panel)return;workspace.hidden=false;panel.hidden=false;
["imageProviderRow","settingsPanel","reminderPanel","videoEditorPanel","toolPrompt","toolActions","toolOutput","imageBlueprintPanel","toolImage"].forEach(id=>{const el=$(id);if(el)el.hidden=true});
$("toolTitle").textContent="Music & Video Downloader";$("toolEyebrow").textContent="SAVE AUTHORIZED MEDIA";$("toolDescription").textContent="Download direct media files you own or are authorized to save.";document.querySelectorAll(".bottom-nav .nav-tool").forEach(b=>b.classList.toggle("active",b.dataset.tool==="downloader"));panel.scrollIntoView({behavior:"smooth",block:"start"});}
document.querySelector('.bottom-nav [data-tool="downloader"]')?.addEventListener("click",openPanel);
$("mediaLocalFile")?.addEventListener("change",event=>{const input=event.currentTarget,file=input.files?.[0];if(!file)return;clearResult();const mediaType=/^(audio|video)\//i.test(file.type),mediaExtension=/\.(mp3|m4a|wav|ogg|flac|aac|mp4|m4v|webm|mov|avi)$/i.test(file.name);if(!mediaType&&!mediaExtension){say("Choose a supported audio or video file.");input.value="";return}if(file.size>250*1024*1024){say("This file exceeds the 250 MB browser limit.");input.value="";return}showBlob(file,safeName(file.name,"luttapi-media"),"file from this device");input.value="";});
$("mediaDownloadLink")?.addEventListener("click",()=>{setTimeout(()=>say("Download started. Your browser controls where the file is saved."),100)});
$("mediaDownloaderPanel")?.addEventListener("DOMNodeRemoved",clearResult);
})();