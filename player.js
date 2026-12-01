const byId = (id) => document.getElementById(id);
const audio = byId("audio");
const library = byId("library");
const player = byId("player");
const cover = byId("cover");
const seek = byId("seek");
const seekWave = byId("seek-wave");
const playPause = byId("play-pause");
const errorMessage = byId("audio-error");
const importStatus = byId("import-status");
const folderInput = byId("folder-input");
const filesInput = byId("files-input");
const storageKey = "circuit-01.selectedTrack";

const demos = [
  { id: "it-cant-last", title: "It Can't Last", artist: "Gustavo Santaolalla", duration: 139 },
  { id: "bones", title: "Bones", artist: "Low Roar", duration: 169 },
  { id: "cornfield-chase", title: "Cornfield Chase", artist: "Hans Zimmer", duration: 126 },
];
const localTracks = [];
const localKeys = new Set();

let selectedTrack;
let currentQueue;
let mediaUrl;
let imageUrl;
let selection = 0;
let progressFrame;

function formatTime(seconds) {
  const total = Math.floor(Math.max(0, seconds));
  return `${Math.floor(total / 60)}:${String(total % 60).padStart(2, "0")}`;
}

function makeWave(element, layers) {
  const heights = [
    4, 5, 7, 10, 14, 24, 12, 32, 41, 18, 52, 67, 27, 58, 84, 44, 66, 100, 76,
    49, 63, 31, 44, 56, 25, 33, 19, 24, 12, 15, 8, 10, 7, 5, 5, 4, 3,
  ];
  for (const className of layers) {
    const layer = document.createElement("div");
    layer.className = `wave-layer ${className}`;
    for (const height of heights) {
      const bar = document.createElement("span");
      bar.className = "wave-bar";
      bar.style.setProperty("--height", `${height}%`);
      layer.append(bar);
    }
    element.append(layer);
  }
}

function renderList(list, tracks) {
  list.replaceChildren();
  for (const track of tracks) {
    const item = document.createElement("li");
    const button = document.createElement("button");
    button.className = "track-option";
    button.type = "button";
    if (track === selectedTrack) button.setAttribute("aria-current", "true");

    const thumbnail = document.createElement(track.id ? "img" : "span");
    thumbnail.className = "track-thumb";
    if (track.id) {
      thumbnail.alt = "";
      thumbnail.src = `demo/${track.id}.jpg`;
    } else {
      thumbnail.classList.add("file-icon");
      thumbnail.setAttribute("aria-hidden", "true");
      thumbnail.textContent = "♪";
    }

    const label = document.createElement("span");
    label.className = "track-name";
    label.textContent = track.title;
    button.append(thumbnail, label);
    if (track.duration) {
      const time = document.createElement("span");
      time.className = "track-time";
      time.textContent = formatTime(track.duration);
      button.append(time);
    }
    button.addEventListener("click", () => {
      if (track === selectedTrack) showPlayer(true);
      else selectTrack(track, tracks, false, true);
    });
    item.append(button);
    list.append(item);
  }
}

function showLibrary() {
  audio.pause();
  renderList(byId("demo-list"), demos);
  renderList(byId("local-list"), localTracks);
  byId("local-library").hidden = localTracks.length === 0;
  player.hidden = true;
  library.hidden = false;
  (library.querySelector('[aria-current="true"]') ?? byId("library-title")).focus();
}

function importFiles(input) {
  const files = [...input.files];
  input.value = "";
  if (!files.length) return;

  const audioFiles = files.filter((file) =>
    file.type.startsWith("audio/") || /\.(flac|mp3|wav|m4a|aac|ogg|opus|webm|oga|mp4|aiff?)$/i.test(file.name)
  );
  audioFiles.sort((a, b) => (a.webkitRelativePath || a.name).localeCompare(
    b.webkitRelativePath || b.name, undefined, { numeric: true }
  ));

  let added = 0;
  for (const file of audioFiles) {
    const key = JSON.stringify([file.webkitRelativePath || file.name, file.size, file.lastModified]);
    if (localKeys.has(key)) continue;
    localKeys.add(key);
    localTracks.push({ file, title: file.name.replace(/\.[^.]+$/, "") || file.name });
    added += 1;
  }

  importStatus.hidden = false;
  if (added) {
    importStatus.textContent = `Добавлено файлов: ${added}`;
  } else {
    importStatus.textContent = audioFiles.length ? "Эти файлы уже в списке." : "Аудиофайлы не найдены.";
  }
  byId("local-library").hidden = localTracks.length === 0;
  renderList(byId("local-list"), localTracks);
}

function pictureBlob(buffer) {
  const view = new DataView(buffer);
  let offset = 0;
  function readNumber() {
    const number = view.getUint32(offset);
    offset += 4;
    return number;
  }
  function readBytes(size) {
    if (size > buffer.byteLength - offset) throw new RangeError("Incomplete FLAC picture");
    const bytes = new Uint8Array(buffer, offset, size);
    offset += size;
    return bytes;
  }

  const type = readNumber();
  const mime = new TextDecoder().decode(readBytes(readNumber()));
  if (!/^image\/(jpeg|png|webp|gif|bmp)$/i.test(mime)) return null;
  readBytes(readNumber());
  readBytes(16);
  const data = readBytes(readNumber());
  return { type, blob: new Blob([data], { type: mime }) };
}

async function findFlacCover(file) {
  const signature = await file.slice(0, 4).text();
  if (signature !== "fLaC") return null;
  let alternative;

  for (let offset = 4; offset + 4 <= file.size;) {
    const header = new DataView(await file.slice(offset, offset + 4).arrayBuffer());
    const marker = header.getUint8(0);
    const size = header.getUint32(0) & 0xffffff;
    const end = offset + 4 + size;
    if (end > file.size) break;
    if ((marker & 127) === 6) {
      try {
        const picture = pictureBlob(await file.slice(offset + 4, end).arrayBuffer());
        if (picture?.type === 3) return picture.blob;
        alternative ??= picture?.blob;
      } catch {
        // A malformed metadata block does not prevent audio playback.
      }
    }
    if (marker & 128) break;
    offset = end;
  }
  return alternative;
}

async function setCover(track, request) {
  cover.hidden = true;
  cover.removeAttribute("src");
  if (imageUrl) URL.revokeObjectURL(imageUrl);
  imageUrl = undefined;
  if (track.id) {
    cover.src = `demo/${track.id}.jpg`;
  } else if (/\.flac$/i.test(track.file.name) || /flac/i.test(track.file.type)) {
    try {
      const image = await findFlacCover(track.file);
      if (!image || request !== selection) return;
      imageUrl = URL.createObjectURL(image);
      cover.src = imageUrl;
    } catch {
      // The brand artwork stays visible if the local image cannot be read.
    }
  }
}

function restoreDemo() {
  try {
    const id = localStorage.getItem(storageKey);
    return demos.find((track) => track.id === id || `demo/${track.id}.flac` === id);
  } catch {
    return undefined;
  }
}

function showPlayer(focusTitle) {
  library.hidden = true;
  player.hidden = false;
  if (focusTitle) byId("track-title").focus();
}

function selectTrack(track, queue, shouldPlay, focusTitle = false) {
  selection += 1;
  selectedTrack = track;
  currentQueue = queue;
  audio.pause();
  const previousUrl = mediaUrl;
  mediaUrl = track.file ? URL.createObjectURL(track.file) : undefined;
  audio.src = mediaUrl ?? `demo/${track.id}.flac`;
  audio.load();
  if (previousUrl) URL.revokeObjectURL(previousUrl);
  if (track.id) {
    try {
      localStorage.setItem(storageKey, track.id);
    } catch {
      // Playback also works with storage disabled.
    }
  }

  errorMessage.hidden = true;
  byId("track-title").textContent = track.title;
  const artist = byId("track-artist");
  artist.textContent = track.artist ?? "";
  artist.hidden = !track.artist;
  setCover(track, selection);
  byId("previous").disabled = queue.length < 2;
  byId("next").disabled = queue.length < 2;
  showPlayer(focusTitle);
  updateProgress();
  updateTransport();
  if (shouldPlay) playSelected();
}

function switchTrack(direction) {
  const index = currentQueue.indexOf(selectedTrack);
  const nextIndex = (index + direction + currentQueue.length) % currentQueue.length;
  selectTrack(currentQueue[nextIndex], currentQueue, !audio.paused && !audio.ended);
}

function showError() {
  errorMessage.textContent = "Не удалось воспроизвести трек. Выберите другой файл.";
  errorMessage.hidden = false;
  updateTransport();
}

async function playSelected() {
  const request = selection;
  errorMessage.hidden = true;
  try {
    await audio.play();
  } catch (error) {
    if (request === selection && error.name !== "AbortError") showError();
  }
}

function updateProgress() {
  const duration = Number.isFinite(audio.duration) && audio.duration > 0 ? audio.duration : 0;
  const position = duration ? Math.min(audio.currentTime, duration) : 0;
  seek.disabled = !duration;
  seek.max = duration;
  seek.value = position;
  seek.setAttribute("aria-valuetext", duration ? `${formatTime(position)} из ${formatTime(duration)}` : "Длительность неизвестна");
  byId("elapsed").textContent = formatTime(position);
  byId("duration").textContent = duration ? formatTime(duration) : "–:––";
  updateWave();
}

function updateWave() {
  const duration = Number.isFinite(audio.duration) ? audio.duration : 0;
  const percent = duration > 0 ? Math.min(100, audio.currentTime / duration * 100) : 0;
  seekWave.style.setProperty("--progress", `${percent}%`);
}

function updateFrame() {
  updateWave();
  progressFrame = requestAnimationFrame(updateFrame);
}

function updateTransport() {
  const playing = !audio.paused && !audio.ended && !audio.error;
  playPause.classList.toggle("is-playing", playing);
  playPause.setAttribute("aria-label", playing ? "Пауза" : "Воспроизвести");
  cancelAnimationFrame(progressFrame);
  if (playing) progressFrame = requestAnimationFrame(updateFrame);
}

cover.addEventListener("load", () => { cover.hidden = false; });
cover.addEventListener("error", () => { cover.hidden = true; });
byId("show-library").addEventListener("click", showLibrary);
byId("previous").addEventListener("click", () => switchTrack(-1));
byId("next").addEventListener("click", () => switchTrack(1));
playPause.addEventListener("click", () => {
  if (audio.paused || audio.ended) playSelected();
  else audio.pause();
});

byId("choose-folder").hidden = !("webkitdirectory" in folderInput);
byId("choose-folder").addEventListener("click", () => folderInput.click());
byId("choose-files").addEventListener("click", () => filesInput.click());
folderInput.addEventListener("change", () => importFiles(folderInput));
filesInput.addEventListener("change", () => importFiles(filesInput));

seek.addEventListener("input", () => {
  audio.currentTime = seek.valueAsNumber;
  updateProgress();
});
seek.addEventListener("keydown", (event) => {
  const steps = { ArrowLeft: -5, ArrowDown: -5, ArrowRight: 5, ArrowUp: 5 };
  if (event.key in steps) {
    event.preventDefault();
    audio.currentTime = Math.min(audio.duration, Math.max(0, audio.currentTime + steps[event.key]));
  } else if (event.key === "Home" || event.key === "End") {
    event.preventDefault();
    audio.currentTime = event.key === "Home" ? 0 : audio.duration;
  }
});

for (const event of ["loadedmetadata", "durationchange", "timeupdate", "emptied", "seeked", "ended"]) {
  audio.addEventListener(event, updateProgress);
}
for (const event of ["play", "pause", "ended"]) audio.addEventListener(event, updateTransport);
audio.addEventListener("error", showError);

makeWave(byId("startup-wave"), ["wave-bright"]);
makeWave(byId("cover-wave"), ["wave-bright"]);
makeWave(seekWave, ["", "wave-bright"]);
renderList(byId("demo-list"), demos);
const saved = restoreDemo();
if (saved) selectTrack(saved, demos, false);
