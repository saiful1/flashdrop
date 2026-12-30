// Set this to your deployed Cloudflare Worker URL, e.g. wss://flashdrop-signal.YOUR-SUBDOMAIN.workers.dev
const SIGNALING_URL = "wss://flashdrop-signaling.24hourbot.workers.dev";
const $ = (id) => document.getElementById(id);
const CHUNK_SIZE = 16 * 1024;
const MAX_BUFFERED = 1024 * 1024;
let roomId = null, isCreator = false, ws = null, pc = null, dc = null;
let connected = false, pendingCandidates = [], incoming = null, toastTimer = null;

function toast(message) {
  const el = $("toast"); el.textContent = message; el.classList.add("show");
  clearTimeout(toastTimer); toastTimer = setTimeout(() => el.classList.remove("show"), 2600);
}
function setStatus(text) { $("topStatus").textContent = text; }
function setConnected(value) {
  connected = value;
  $("connectionState").classList.toggle("connected", value);
  $("connectionState").innerHTML = `<i></i> ${value ? "Connected" : "Waiting for peer"}`;
  $("peerNote").innerHTML = value ? '<span class="pulse" style="background:#5be0a6"></span> Device connected. You can send files now.' : '<span class="pulse"></span> Waiting for the other device to join.';
  $("fileInput").disabled = !value;
}
function makeRoomId() {
  const bytes = crypto.getRandomValues(new Uint8Array(6));
  return [...bytes].map(x => x.toString(16).padStart(2,"0")).join("").toUpperCase();
}
function roomLink() { const u = new URL(location.href); u.hash = `room=${roomId}`; return u.href; }
function showSession() {
  $("homeView").classList.add("hidden"); $("sessionView").classList.remove("hidden");
  $("panelTitle").textContent = "Your sharing room"; $("roomCode").textContent = roomId;
  $("qrcode").innerHTML = "";
  const link = roomLink();
  if (window.QRCode) new QRCode($("qrcode"), {text:link,width:126,height:126,colorDark:"#101827",colorLight:"#ffffff"});
  else $("qrcode").textContent = "QR library unavailable";
}
function parseRoom(value) {
  value = value.trim();
  try { if (value.includes("://")) { const u = new URL(value); return new URLSearchParams(u.hash.slice(1)).get("room") || u.hash.replace("#",""); } } catch {}
  return value.replace(/^#?room=/,"").replace(/^#/,"").trim().toUpperCase();
}
function start(create, requestedRoom) {
  if (!SIGNALING_URL.startsWith("wss://") || SIGNALING_URL.includes("YOUR-WORKER")) {
    toast("First configure SIGNALING_URL in public/app.js"); return;
  }
  roomId = requestedRoom || makeRoomId(); isCreator = create;
  showSession(); setStatus("Connecting to signaling…");
  history.replaceState(null,"",roomLink());
  ws = new WebSocket(`${SIGNALING_URL.replace(/\/$/,"")}/room/${encodeURIComponent(roomId)}`);
  ws.onopen = () => { setStatus("Room ready"); toast("Room opened. Share the invite link."); };
  ws.onmessage = async (event) => {
    let msg; try { msg = JSON.parse(event.data); } catch { return; }
    if (msg.type === "peer-joined" && isCreator) await createOffer();
    if (msg.type === "offer" && !isCreator) {
      await ensurePeer();
      await pc.setRemoteDescription(msg.sdp);
      await flushCandidates();
      const answer = await pc.createAnswer(); await pc.setLocalDescription(answer);
      sendSignal({type:"answer",sdp:pc.localDescription});
    }
    if (msg.type === "answer" && isCreator && pc) {
      await pc.setRemoteDescription(msg.sdp); await flushCandidates();
    }
    if (msg.type === "candidate") {
  if (pc && pc.remoteDescription) {
    await pc.addIceCandidate(msg.candidate).catch(err => {
      console.error("ICE candidate error:", err);
    });
  } else {
    pendingCandidates.push(msg.candidate);
  }
}
    if (msg.type === "peer-left") { setConnected(false); setStatus("Peer disconnected"); }
    if (msg.type === "room-full") { toast("This room already has two devices."); leave(false); }
  };
  ws.onerror = () => { setStatus("Signaling connection error"); toast("Could not connect. Check Worker URL and deployment."); };
  ws.onclose = () => { if (roomId) setStatus("Signaling disconnected"); };
}
function sendSignal(message) { if (ws?.readyState === WebSocket.OPEN) ws.send(JSON.stringify(message)); }
async function ensurePeer() {
  if (pc) return;
  pc = new RTCPeerConnection({iceServers:[
    {urls:"stun:stun.l.google.com:19302"},
    {urls:"stun:stun1.l.google.com:19302"}
  ]});
  pc.onicecandidate = e => { if (e.candidate) sendSignal({type:"candidate",candidate:e.candidate}); };
  pc.onconnectionstatechange = () => {
    if (pc.connectionState === "connected") { setConnected(true); setStatus("Peer connected"); }
    if (["failed","disconnected","closed"].includes(pc.connectionState)) setConnected(false);
  };
  pc.ondatachannel = e => setupDataChannel(e.channel);
}
function setupDataChannel(channel) {
  dc = channel; dc.binaryType = "arraybuffer"; dc.bufferedAmountLowThreshold = 256 * 1024;
  dc.onopen = () => { setConnected(true); setStatus("Peer connected"); };
  dc.onclose = () => setConnected(false);
  dc.onmessage = handleData;
}
async function createOffer() {
  await ensurePeer();
  setupDataChannel(pc.createDataChannel("flashdrop-files",{ordered:true}));
  const offer = await pc.createOffer(); await pc.setLocalDescription(offer);
  sendSignal({type:"offer",sdp:pc.localDescription});
}
async function flushCandidates() {
  for (const candidate of pendingCandidates) await pc.addIceCandidate(candidate).catch(()=>{});
  pendingCandidates = [];
}
function formatSize(n) {
  if (n < 1024) return `${n} B`;
  const units=["KB","MB","GB","TB"]; let i=-1; do { n/=1024; i++; } while(n>=1024 && i<units.length-1);
  return `${n.toFixed(1)} ${units[i]}`;
}
function addTransfer(name, size, direction) {
  const id = "f" + Math.random().toString(36).slice(2);
  const item = document.createElement("div"); item.className="transfer-item"; item.id=id;
  item.innerHTML = `<div class="file-row"><span class="file-name"></span><span class="file-meta"></span></div><div class="progress-track"><div class="progress-fill"></div></div>`;
  item.querySelector(".file-name").textContent = `${direction === "send" ? "↑ " : "↓ "}${name}`;
  item.querySelector(".file-meta").textContent = `0% · ${formatSize(size)}`;
  $("transferList").prepend(item); return item;
}
function updateTransfer(item, percent, label) {
  item.querySelector(".progress-fill").style.width = `${percent}%`;
  item.querySelector(".file-meta").textContent = label || `${Math.round(percent)}%`;
}
function waitForBuffer() {
  if (!dc || dc.bufferedAmount <= MAX_BUFFERED) return Promise.resolve();
  return new Promise(resolve => {
    const done = () => { dc.removeEventListener("bufferedamountlow", done); resolve(); };
    dc.addEventListener("bufferedamountlow", done);
  });
}
async function sendFiles(files) {
  if (!dc || dc.readyState !== "open") { toast("Wait until the other device connects."); return; }
  for (const file of files) {
    const item = addTransfer(file.name,file.size,"send");
    try {
      dc.send(JSON.stringify({kind:"file-start",name:file.name,size:file.size,mime:file.type || "application/octet-stream"}));
      let sent=0;
      while (sent < file.size) {
        await waitForBuffer();
        const chunk = await file.slice(sent,Math.min(sent+CHUNK_SIZE,file.size)).arrayBuffer();
        dc.send(chunk); sent += chunk.byteLength;
        updateTransfer(item,file.size ? sent/file.size*100 : 100,`${file.size ? Math.round(sent/file.size*100) : 100}% · ${formatSize(sent)}`);
      }
      dc.send(JSON.stringify({kind:"file-end"}));
      updateTransfer(item,100,"Sent · "+formatSize(file.size));
    } catch (err) { updateTransfer(item,0,"Failed"); toast("Transfer interrupted: "+err.message); break; }
  }
}
function handleData(event) {
  if (typeof event.data === "string") {
    let msg; try { msg=JSON.parse(event.data); } catch { return; }
    if (msg.kind === "file-start") {
      incoming={name:msg.name,size:msg.size,mime:msg.mime,chunks:[],received:0,item:addTransfer(msg.name,msg.size,"receive")};
    } else if (msg.kind === "file-end" && incoming) {
      const blob = new Blob(incoming.chunks,{type:incoming.mime});
      const url=URL.createObjectURL(blob), a=document.createElement("a");
      a.href=url; a.download=incoming.name; document.body.appendChild(a); a.click(); a.remove();
      setTimeout(()=>URL.revokeObjectURL(url),60000);
      updateTransfer(incoming.item,100,"Received · "+formatSize(incoming.size));
      toast("Received "+incoming.name); incoming=null;
    }
  } else if (incoming) {
    incoming.chunks.push(event.data); incoming.received += event.data.byteLength;
    updateTransfer(incoming.item,incoming.size ? incoming.received/incoming.size*100 : 100,`${incoming.size ? Math.round(incoming.received/incoming.size*100) : 100}% · ${formatSize(incoming.received)}`);
  }
}
function leave(reset=true) {
  if (dc) { try{dc.close()}catch{} dc=null; }
  if (pc) { try{pc.close()}catch{} pc=null; }
  if (ws) { try{ws.close()}catch{} ws=null; }
  roomId=null; setConnected(false);
  if (reset) {
    $("sessionView").classList.add("hidden"); $("homeView").classList.remove("hidden");
    $("panelTitle").textContent="Start a transfer"; $("transferList").innerHTML="";
    history.replaceState(null,"",location.pathname+location.search); setStatus("Ready to connect");
  }
}
$("createBtn").onclick=()=>start(true);
$("joinBtn").onclick=()=>{ const value=$("roomInput").value; if(value) start(false,parseRoom(value)); else { $("roomInput").focus(); toast("Enter a room code or invite link."); } };
$("joinCodeBtn").onclick=()=>{ const value=$("roomInput").value; if(value) start(false,parseRoom(value)); else toast("Enter a room code or invite link."); };
$("copyCodeBtn").onclick=async()=>{await navigator.clipboard.writeText(roomLink());toast("Invite link copied");};
$("copyLinkBtn").onclick=async()=>{await navigator.clipboard.writeText(roomLink());toast("Invite link copied");};
$("leaveBtn").onclick=()=>leave();
$("browseBtn").onclick=()=>$("fileInput").click();
$("fileInput").onchange=e=>{sendFiles([...e.target.files]);e.target.value="";};
$("dropzone").addEventListener("dragover",e=>{e.preventDefault();$("dropzone").classList.add("dragover");});
$("dropzone").addEventListener("dragleave",()=> $("dropzone").classList.remove("dragover"));
$("dropzone").addEventListener("drop",e=>{e.preventDefault();$("dropzone").classList.remove("dragover");sendFiles([...e.dataTransfer.files]);});
const initial = new URLSearchParams(location.hash.slice(1)).get("room");
if (initial) { $("roomInput").value=initial; start(false,initial); }
