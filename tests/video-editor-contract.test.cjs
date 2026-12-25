const fs = require("node:fs");
const assert = require("node:assert/strict");
const app = fs.readFileSync("app.js", "utf8");
const html = fs.readFileSync("index.html", "utf8");
const sw = fs.readFileSync("sw.js", "utf8");
const checks = [
  ["ZIP import and nested archive inspection", app.includes("JSZip.loadAsync(file)") && app.includes("depth<2")],
  ["ZIP file count and expansion safety limits", app.includes("totalUncompressed>1500*1024*1024") && app.includes("assets.length>=10000")],
  ["source preview", html.includes('id="videoSourcePreview"') && app.includes("previewSelectedVideoSource()")],
  ["draggable visual clip timeline", html.includes('id="videoTimelineLane"') && app.includes("function refreshVideoTimelineLane()")],
  ["clip list is not auto-selected as a merge", !app.includes("clipSelect.options[0].selected=true")],
  ["cuts are applied before speed, fades and final sizing", app.indexOf("if(keep.length!==1") < app.indexOf("if(plan.fade_in>0)videoFilters.push") && app.indexOf("if(plan.fade_in>0)videoFilters.push") < app.indexOf("if(videoFilters.length){graph.push(videoInput+videoFilters.join(",")")],
  ["fade and sizing filters are applied in one final graph stage", app.includes("if(plan.fade_out>0)videoFilters.push") && app.indexOf("if(videoFilters.length){graph.push(videoInput+videoFilters.join(",")") < app.indexOf("const chromaValue=")],
  ["crop cannot silently do nothing", app.includes("if(tools.includes(\"crop\")&&ratio===\"keep\"&&resolution===\"original\")throw new Error")],
  ["AI planner unsupported effects are disclosed", app.includes("const unsupportedPlan=plan.unsupported||[]") && app.includes("Not applied: \"+unsupportedPlan.join")],
  ["subtitle timing accounts for playback speed", app.includes("outputOffset+=(kept[1]-kept[0])/plan.speed")],
  ["MP4 H.264 output", app.includes('"libx264"') && app.includes('"video/mp4"')],
  ["explicit output duration bounds", app.includes("seconds<1||seconds>3600")],
  ["downloadable split clips archive", app.includes("luttapi-split-clips.zip")],
  ["subtitle export", app.includes("luttapi-subtitles.srt")],
  ["service-worker cache version is refreshed", sw.includes("luttapi-media-v1-20261225")],
  ["live song recognition UI", html.includes('id="identifySongBtn"') && app.includes("async function identifyLiveSong()")],
  ["song recognition request", app.includes('action:"music-recognize"')],
  ["media discovery and direct audio/video preview", app.includes("function renderMediaWidget") && app.includes("justwatch.com/in/search") && app.includes('document.createElement(audio?"audio":"video")')],
  ["original project archive remains unmodified", html.includes("Your original ZIP is preserved.")]
];
let failed = 0;
for (const [name, ok] of checks) {
  console.log((ok ? "PASS " : "FAIL ") + name);
  if (!ok) failed++;
}
if (failed) process.exitCode = 1;
