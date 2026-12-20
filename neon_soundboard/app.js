(() => {
  "use strict";
  const $ = id => document.getElementById(id);
  const colors = ["#ff39bd","#a46aff","#438bff","#24d9ed","#31e88d","#c4f53c","#ffdc39","#ff9a37","#ff594b","#ff3c83","#d64dff","#8a5bff"];
  const DB_NAME = "neon-soundboard-db", STORE = "sounds";
  let db, sounds = [], assignments = Array(12).fill(null), selectedPad = 0, selectedSound = null;
  let master = .85, snippet = .45, exclusive = true, showNames = true, muted = false;
  let activeSources = new Map(), pressTimers = new Map(), toastTimer;

  function openDB() {
    return new Promise((resolve, reject) => {
      const request = indexedDB.open(DB_NAME, 1);
      request.onupgradeneeded = () => request.result.createObjectStore(STORE, {keyPath:"id"});
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }
  function transaction(mode, action) {
    return new Promise((resolve, reject) => {
      const tx = db.transaction(STORE, mode), store = tx.objectStore(STORE);
      let result;
      try { result = action(store); } catch (e) { reject(e); return; }
      tx.oncomplete = () => resolve(result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }
  const putSound = sound => transaction("readwrite", s => s.put(sound));
  const deleteSound = id => transaction("readwrite", s => s.delete(id));
  function getAllSounds() {
    return new Promise((resolve, reject) => {
      const req = db.transaction(STORE).objectStore(STORE).getAll();
      req.onsuccess = () => resolve(req.result.sort((a,b)=>a.name.localeCompare(b.name)));
      req.onerror = () => reject(req.error);
    });
  }
  function persistAssignments() {
    try { localStorage.setItem("neon-soundboard-assignments", JSON.stringify(assignments)); }
    catch(e) { showToast("Could not save assignments in this browser."); }
  }
  function restoreAssignments() {
    try {
      const saved = JSON.parse(localStorage.getItem("neon-soundboard-assignments") || "[]");
      if (Array.isArray(saved)) assignments = Array.from({length:12},(_,i)=>saved[i] || null);
    } catch(e) {}
  }
  function showToast(message) {
    $("toast").textContent = message; $("toast").classList.add("show");
    clearTimeout(toastTimer); toastTimer = setTimeout(()=>$("toast").classList.remove("show"),2300);
  }
  function formatTime(seconds) {
    if (!Number.isFinite(seconds)) return "00:00";
    const m = Math.floor(seconds/60), s = Math.floor(seconds%60);
    return `${String(m).padStart(2,"0")}:${String(s).padStart(2,"0")}`;
  }
  function assignedSound(index) { return sounds.find(s=>s.id===assignments[index]) || null; }
  function renderPads() {
    const grid = $("padGrid"); grid.innerHTML = "";
    assignments.forEach((id,i)=>{
      const sound = assignedSound(i), button = document.createElement("button");
      button.className = "pad" + (sound?"":" empty") + (i===selectedPad?" selected":"");
      button.style.setProperty("--pad-color",colors[i]);
      button.innerHTML = `<span class="pad-num">${String(i+1).padStart(2,"0")}</span><span class="pad-wave">∿</span><span class="pad-name"></span>`;
      button.querySelector(".pad-name").textContent = sound && showNames ? sound.name : sound ? "ASSIGNED" : "TAP TO ASSIGN";
      button.setAttribute("aria-label",`Pad ${i+1}${sound?", "+sound.name:", empty"}`);
      button.addEventListener("click",()=>selectPad(i));
      button.addEventListener("pointerdown",e=>{ if(e.pointerType==="mouse" && e.button!==0)return; e.preventDefault(); beginPad(i,button); });
      button.addEventListener("pointerup",()=>endPad(i));
      button.addEventListener("pointercancel",()=>endPad(i));
      button.addEventListener("lostpointercapture",()=>endPad(i));
      button.addEventListener("contextmenu",e=>e.preventDefault());
      grid.appendChild(button);
    });
    $("assignedCount").textContent = `${assignments.filter(id=>id && sounds.some(s=>s.id===id)).length} / 12 ASSIGNED`;
    updateSelectedPanel();
  }
  function selectPad(index) {
    selectedPad=index; renderPads();
    const sound=assignedSound(index);
    $("screenStatus").textContent="PAD SELECTED";
    $("screenHint").textContent=sound?"Ready to trigger or reassign":"Choose a sound from the library";
  }
  function updateSelectedPanel() {
    const sound=assignedSound(selectedPad);
    $("selectedPadLabel").textContent=`PAD ${String(selectedPad+1).padStart(2,"0")}`;
    $("assignedName").textContent=sound?sound.name:"No sound assigned";
    $("screenPad").textContent=`PAD: ${String(selectedPad+1).padStart(2,"0")}`;
    $("screenSound").textContent=`SOUND: ${sound?sound.name:"— EMPTY —"}`;
    $("screenMode").textContent=`MODE: TAP ${snippet.toFixed(2)}s / HOLD`;
    $("clipLength").textContent=sound?formatTime(sound.duration):"00:00";
    $("playbackModeText").textContent="TAP / HOLD";
  }
  function renderLibrary() {
    const query=$("searchSounds").value.toLowerCase(), list=$("soundList"); list.innerHTML="";
    const visible=sounds.filter(s=>s.name.toLowerCase().includes(query));
    $("libraryCount").textContent=`${visible.length} AUDIO FILE${visible.length===1?"":"S"}`;
    if(!visible.length){list.innerHTML='<div class="empty-library">No matching sounds.<br>Add audio with BROWSE.</div>';return;}
    visible.forEach(sound=>{
      const item=document.createElement("button"); item.className="sound-item"+(selectedSound===sound.id?" selected":"");
      const icon=document.createElement("span"); icon.className="play-icon"; icon.textContent="▶";
      const name=document.createElement("span"); name.className="file-name"; name.textContent=sound.name;
      const size=document.createElement("small"); size.textContent=formatTime(sound.duration);
      item.append(icon,name,size);
      item.addEventListener("click",()=>{selectedSound=sound.id;renderLibrary();$("screenStatus").textContent="SOUND SELECTED";$("screenHint").textContent="Assign this sound to the selected pad";});
      item.addEventListener("dblclick",()=>previewSound(sound.id));
      list.appendChild(item);
    });
  }
  function stopAll() { for(const [i,source] of activeSources){try{source.stop()}catch(e){} activeSources.delete(i)} document.querySelectorAll(".pad.active").forEach(p=>p.classList.remove("active")); }
  function playSound(id,index,{duration=null,continueToEnd=false}={}) {
    const sound=sounds.find(s=>s.id===id); if(!sound||muted)return;
    if(exclusive) stopAll(); else if(activeSources.has(index)){try{activeSources.get(index).stop()}catch(e){}}
    const audio=new Audio(URL.createObjectURL(sound.blob));
    audio.volume=master; audio.preload="auto";
    const pad=document.querySelectorAll(".pad")[index];
    if(pad)pad.classList.add("active");
    activeSources.set(index,audio);
    const cleanup=()=>{if(activeSources.get(index)===audio)activeSources.delete(index);if(pad)pad.classList.remove("active");};
    audio.addEventListener("ended",cleanup,{once:true}); audio.addEventListener("error",cleanup,{once:true});
    audio.play().catch(()=>{cleanup();showToast("This audio format could not be played by your browser.");});
    if(duration!==null&&!continueToEnd) setTimeout(()=>{if(!audio.paused){audio.pause();audio.currentTime=0;cleanup();}},duration*1000);
    return audio;
  }
  function beginPad(index,button) {
    selectPad(index);
    const sound=assignedSound(index); if(!sound){showToast("Select a sound and assign it to this pad.");return;}
    if(pressTimers.has(index))return;
    const token={held:false,audio:null};
    pressTimers.set(index,token);
    token.timer=setTimeout(()=>{token.held=true;token.audio=playSound(sound.id,index,{continueToEnd:true});},170);
  }
  function endPad(index) {
    const token=pressTimers.get(index); if(!token)return;
    clearTimeout(token.timer); pressTimers.delete(index);
    if(token.held) {
      const audio=token.audio;
      if(audio && !audio.paused){audio.pause();audio.currentTime=0;}
      if(activeSources.get(index)===audio)activeSources.delete(index);
      document.querySelectorAll(".pad")[index]?.classList.remove("active");
    } else {
      const sound=assignedSound(index);
      if(sound)playSound(sound.id,index,{duration:snippet});
    }
  }
  function previewSound(id) { const index=assignments.findIndex(x=>x===id); playSound(id,index>=0?index:selectedPad,{continueToEnd:true}); }
  async function importFiles(fileList) {
    const files=[...fileList].filter(f=>f.type.startsWith("audio/")||/\.(mp3|wav|ogg|m4a|aac|flac)$/i.test(f.name));
    if(!files.length){showToast("Choose audio files (MP3, WAV, OGG, M4A).");return;}
    let added=0;
    for(const file of files){
      const id=crypto.randomUUID?crypto.randomUUID():`${Date.now()}-${Math.random()}`;
      try{await putSound({id,name:file.name,blob:file,duration:0,added:Date.now()});added++}catch(e){showToast("Storage is full or this file could not be saved.");break;}
    }
    sounds=await getAllSounds();
    for(const sound of sounds){if(!sound.duration){const url=URL.createObjectURL(sound.blob);const a=new Audio();a.preload="metadata";a.src=url;await new Promise(resolve=>{a.onloadedmetadata=()=>{sound.duration=a.duration;resolve()};a.onerror=resolve;setTimeout(resolve,1500)});URL.revokeObjectURL(url);if(sound.duration)await putSound(sound);}}
    renderLibrary();renderPads();showToast(`${added} sound${added===1?"":"s"} added to your library.`);
  }
  function assignSelected() {
    if(!selectedSound||!sounds.some(s=>s.id===selectedSound)){showToast("Choose a sound in the library first.");return;}
    assignments[selectedPad]=selectedSound;persistAssignments();renderPads();renderLibrary();
    $("screenStatus").textContent="ASSIGNMENT SAVED";$("screenHint").textContent=`${sounds.find(s=>s.id===selectedSound).name} assigned to pad ${selectedPad+1}`;
    showToast(`Sound assigned to pad ${selectedPad+1}.`);
  }
  function clearSelected() {
    assignments[selectedPad]=null;persistAssignments();renderPads();$("screenStatus").textContent="PAD CLEARED";showToast(`Pad ${selectedPad+1} cleared.`);
  }
  function menuAction(name) {
    document.querySelectorAll(".menu-choice").forEach(b=>b.classList.toggle("active",b.dataset.menu===name));
    const labels={assign:["MENU / ASSIGN SOUND","Select a pad, then choose a sound"],library:["MENU / SOUND LIBRARY","Browse or preview your uploaded audio"],settings:["MENU / SETTINGS","Adjust playback behavior and display"]};
    $("screenTitle").textContent=labels[name][0];$("screenHint").textContent=labels[name][1];
    if(name==="settings")$("settingsDialog").showModal();
    if(name==="library")$("searchSounds").focus();
  }
  async function init() {
    try{db=await openDB();sounds=await getAllSounds();restoreAssignments();}
    catch(e){showToast("Browser storage unavailable. Try a current browser.");}
    renderLibrary();renderPads();
    $("masterVolume").addEventListener("input",e=>{master=Number(e.target.value)/100;$("masterValue").textContent=e.target.value+"%";});
    $("snippetLength").addEventListener("input",e=>{snippet=Number(e.target.value);$("snippetValue").textContent=snippet.toFixed(2);updateSelectedPanel();});
    $("browseButton").onclick=$("addSoundsButton").onclick=()=>$("fileInput").click();
    $("fileInput").addEventListener("change",e=>{importFiles(e.target.files);e.target.value="";});
    $("assignButton").onclick=assignSelected;$("clearButton").onclick=clearSelected;
    $("searchSounds").addEventListener("input",renderLibrary);
    $("previewButton").onclick=$("sidePreview").onclick=()=>{if(selectedSound)previewSound(selectedSound);else if(assignedSound(selectedPad))previewSound(assignments[selectedPad]);else showToast("Choose a sound to preview.");};
    $("saveButton").onclick=()=>{persistAssignments();showToast("Assignments saved on this device.");$("saveStatus").textContent="SAVED LOCALLY";};
    $("settingsButton").onclick=()=>menuAction("settings");
    $("navUp").onclick=()=>selectPad((selectedPad+11)%12);$("navDown").onclick=()=>selectPad((selectedPad+1)%12);
    $("powerButton").onclick=()=>{muted=!muted;$("powerButton").style.color=muted?"#ff6666":"#c18cff";if(muted)stopAll();showToast(muted?"Soundboard muted":"Soundboard unmuted");};
    $("exclusiveMode").onchange=e=>exclusive=e.target.checked;$("showNames").onchange=e=>{showNames=e.target.checked;renderPads();};
    document.querySelectorAll(".menu-choice").forEach(b=>b.onclick=()=>menuAction(b.dataset.menu));
    $("screenStatus").textContent="LOCAL READY";
  }
  init();
})();