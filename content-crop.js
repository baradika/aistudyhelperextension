(() => {
  if (window.__studyHelperCropContentLoaded) {
    return;
  }
  window.__studyHelperCropContentLoaded = true;

  const DEFAULT_OUTPUT = "Belum ada output.";
  let overlay = null;
  let shadow = null;
  let canvas = null;
  let ctx = null;
  let image = null;
  let scale = 1;
  let selection = null;
  let dragStart = null;
  let currentMode = "crop";
  let elements = null;
  let resizeHandler = null;

  chrome.runtime.onMessage.addListener((message, _sender, sendResponse) => {
    if (!message || message.type !== "open-crop-overlay") {
      return false;
    }

    openOverlay(message.payload)
      .then(() => sendResponse({ ok: true }))
      .catch((error) => sendResponse({ ok: false, error: error.message || String(error) }));

    return true;
  });

  async function openOverlay(payload) {
    closeOverlay();

    overlay = document.createElement("div");
    overlay.id = "study-helper-ai-overlay";
    overlay.style.position = "fixed";
    overlay.style.inset = "0";
    overlay.style.zIndex = "2147483647";
    overlay.style.background = "#eef2f7";

    shadow = overlay.attachShadow({ mode: "open" });
    shadow.innerHTML = buildOverlayHtml();
    document.documentElement.appendChild(overlay);
    document.documentElement.style.overflow = "hidden";

    canvas = shadow.getElementById("canvas");
    ctx = canvas.getContext("2d");
    elements = {
      heading: shadow.getElementById("heading"),
      sourceTitle: shadow.getElementById("sourceTitle"),
      close: shadow.getElementById("closeOverlay"),
      resetCrop: shadow.getElementById("resetCrop"),
      sendToAi: shadow.getElementById("sendToAi"),
      status: shadow.getElementById("status"),
      answer: shadow.getElementById("answer"),
      copyAnswer: shadow.getElementById("copyAnswer")
    };

    currentMode = payload.mode === "visible-page" ? "visible-page" : "crop";
    elements.sourceTitle.textContent = payload.sourceTitle || "Captured page";
    elements.heading.textContent = currentMode === "visible-page" ? "Analyze visible page" : "Crop soal";
    elements.resetCrop.hidden = currentMode === "visible-page";
    canvas.style.cursor = currentMode === "visible-page" ? "default" : "crosshair";
    bindEvents();

    image = new Image();
    image.onload = () => {
      fitCanvas();
      draw();
      if (currentMode === "visible-page") {
        setStatus("Mengirim screenshot visible page ke Gemini...");
        sendToAi();
      } else {
        setStatus("Drag area soal yang mau dikirim. Kalau tidak crop, full screenshot dikirim.");
      }
    };
    image.onerror = () => setStatus("Screenshot gagal dimuat.", true);
    image.src = payload.screenshotUrl;
  }

  function bindEvents() {
    canvas.addEventListener("mousedown", startCrop);
    canvas.addEventListener("mousemove", updateCrop);
    canvas.addEventListener("mouseup", endCrop);
    canvas.addEventListener("mouseleave", endCrop);
    elements.close.addEventListener("click", closeOverlay);
    elements.resetCrop.addEventListener("click", resetCrop);
    elements.sendToAi.addEventListener("click", sendToAi);
    elements.copyAnswer.addEventListener("click", copyAnswer);

    resizeHandler = () => {
      if (!image || !image.naturalWidth) {
        return;
      }
      fitCanvas();
      draw();
    };
    window.addEventListener("resize", resizeHandler);
  }

  function fitCanvas() {
    const stage = shadow.querySelector(".stage");
    const bounds = stage.getBoundingClientRect();
    const maxWidth = Math.max(320, bounds.width - 36);
    const maxHeight = Math.max(260, bounds.height - 36);

    scale = Math.min(maxWidth / image.naturalWidth, maxHeight / image.naturalHeight, 1);
    canvas.width = Math.round(image.naturalWidth * scale);
    canvas.height = Math.round(image.naturalHeight * scale);
  }

  function draw() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(image, 0, 0, canvas.width, canvas.height);

    if (!selection || selection.w < 2 || selection.h < 2) {
      return;
    }

    ctx.save();
    ctx.fillStyle = "rgba(15, 23, 42, 0.48)";
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.clearRect(selection.x, selection.y, selection.w, selection.h);
    ctx.drawImage(
      image,
      selection.x / scale,
      selection.y / scale,
      selection.w / scale,
      selection.h / scale,
      selection.x,
      selection.y,
      selection.w,
      selection.h
    );
    ctx.strokeStyle = "#1d4ed8";
    ctx.lineWidth = 2;
    ctx.strokeRect(selection.x + 1, selection.y + 1, selection.w - 2, selection.h - 2);
    ctx.restore();
  }

  function startCrop(event) {
    if (currentMode !== "crop") {
      return;
    }
    const point = canvasPoint(event);
    dragStart = point;
    selection = { x: point.x, y: point.y, w: 0, h: 0 };
    draw();
  }

  function updateCrop(event) {
    if (currentMode !== "crop" || !dragStart) {
      return;
    }

    const point = canvasPoint(event);
    const x = clamp(Math.min(dragStart.x, point.x), 0, canvas.width);
    const y = clamp(Math.min(dragStart.y, point.y), 0, canvas.height);
    const endX = clamp(Math.max(dragStart.x, point.x), 0, canvas.width);
    const endY = clamp(Math.max(dragStart.y, point.y), 0, canvas.height);

    selection = {
      x,
      y,
      w: endX - x,
      h: endY - y
    };
    draw();
  }

  function endCrop() {
    if (currentMode !== "crop") {
      return;
    }
    dragStart = null;
  }

  function resetCrop() {
    if (currentMode !== "crop") {
      return;
    }
    selection = null;
    draw();
    setStatus("Crop dihapus. Full screenshot akan dikirim.");
  }

  async function sendToAi() {
    elements.sendToAi.disabled = true;
    if (currentMode === "visible-page") {
      setStatus("Menyiapkan screenshot visible page...");
    } else {
      setStatus("Menyiapkan crop...");
    }
    elements.answer.textContent = "Loading...";

    try {
      const settings = await chrome.storage.local.get([
        "geminiApiKey",
        "geminiModel",
        "answerPrompt"
      ]);

      if (!settings.geminiApiKey) {
        throw new Error("Set Gemini API key di popup extension dulu.");
      }

      const imageDataUrl = buildCroppedImage();
      if (currentMode === "visible-page") {
        setStatus("Mengirim visible page ke Gemini...");
      } else {
        setStatus("Mengirim crop ke Gemini...");
      }

      const response = await chrome.runtime.sendMessage({
        type: "analyze-image",
        payload: {
          imageDataUrl,
          apiKey: settings.geminiApiKey,
          model: settings.geminiModel,
          prompt: settings.answerPrompt
        }
      });

      if (!response.ok) {
        throw new Error(response.error);
      }

      elements.answer.textContent = response.data.answer;
      setStatus("Selesai.");
    } catch (error) {
      elements.answer.textContent = DEFAULT_OUTPUT;
      setStatus(error.message || String(error), true);
    } finally {
      elements.sendToAi.disabled = false;
    }
  }

  function buildCroppedImage() {
    const crop = normalizedCrop();
    const output = document.createElement("canvas");
    output.width = crop.w;
    output.height = crop.h;

    const outputCtx = output.getContext("2d");
    outputCtx.drawImage(
      image,
      crop.x,
      crop.y,
      crop.w,
      crop.h,
      0,
      0,
      crop.w,
      crop.h
    );

    return output.toDataURL("image/png");
  }

  function normalizedCrop() {
    if (!selection || selection.w < 8 || selection.h < 8) {
      return {
        x: 0,
        y: 0,
        w: image.naturalWidth,
        h: image.naturalHeight
      };
    }

    return {
      x: Math.round(selection.x / scale),
      y: Math.round(selection.y / scale),
      w: Math.round(selection.w / scale),
      h: Math.round(selection.h / scale)
    };
  }

  async function copyAnswer() {
    const text = elements.answer.textContent.trim();
    if (!text || text === DEFAULT_OUTPUT || text === "Loading...") {
      setStatus("Belum ada output untuk di-copy.", true);
      return;
    }

    await navigator.clipboard.writeText(text);
    setStatus("Output di-copy.");
  }

  function closeOverlay() {
    if (resizeHandler) {
      window.removeEventListener("resize", resizeHandler);
      resizeHandler = null;
    }

    if (overlay) {
      overlay.remove();
      overlay = null;
    }

    document.documentElement.style.overflow = "";
    shadow = null;
    canvas = null;
    ctx = null;
    image = null;
    selection = null;
    dragStart = null;
  }

  function canvasPoint(event) {
    const rect = canvas.getBoundingClientRect();
    return {
      x: clamp(event.clientX - rect.left, 0, canvas.width),
      y: clamp(event.clientY - rect.top, 0, canvas.height)
    };
  }

  function clamp(value, min, max) {
    return Math.max(min, Math.min(max, value));
  }

  function setStatus(message, isError = false) {
    elements.status.textContent = message;
    elements.status.classList.toggle("error", isError);
  }

  function buildOverlayHtml() {
    return `
      <style>
        :host {
          all: initial;
          color-scheme: light;
          font-family: Inter, ui-sans-serif, system-ui, -apple-system, BlinkMacSystemFont, "Segoe UI", sans-serif;
          color: #17202a;
        }
        * {
          box-sizing: border-box;
        }
        .workspace {
          display: grid;
          grid-template-rows: auto minmax(260px, 1fr) 230px;
          width: 100vw;
          height: 100vh;
          background: #eef2f7;
        }
        .toolbar {
          display: flex;
          align-items: center;
          justify-content: space-between;
          gap: 18px;
          padding: 16px 18px;
          border-bottom: 1px solid #d6deeb;
          background: #ffffff;
        }
        h1,
        h2,
        p {
          margin: 0;
        }
        h1 {
          font-size: 20px;
          font-weight: 760;
        }
        h2 {
          font-size: 15px;
        }
        .toolbar p {
          overflow: hidden;
          max-width: min(700px, 58vw);
          margin-top: 4px;
          color: #617084;
          font-size: 13px;
          text-overflow: ellipsis;
          white-space: nowrap;
        }
        .toolbar-actions,
        .result-head {
          display: flex;
          align-items: center;
          gap: 8px;
        }
        .result-head {
          justify-content: space-between;
        }
        button {
          min-width: 86px;
          min-height: 38px;
          border: 0;
          border-radius: 8px;
          font: inherit;
          font-size: 13px;
          font-weight: 750;
          cursor: pointer;
        }
        button:disabled {
          cursor: not-allowed;
          opacity: 0.62;
        }
        .primary {
          color: #ffffff;
          background: #2463eb;
        }
        .secondary {
          color: #1f2a37;
          background: #e7edf6;
        }
        .small {
          min-width: 72px;
          min-height: 32px;
        }
        .stage {
          display: grid;
          place-items: center;
          overflow: auto;
          padding: 18px;
          background: #dfe7f2;
        }
        canvas {
          display: block;
          max-width: 100%;
          max-height: 100%;
          border: 1px solid #aebbd0;
          border-radius: 8px;
          background: #ffffff;
          box-shadow: 0 12px 32px rgba(31, 42, 55, 0.18);
          cursor: crosshair;
        }
        .result {
          display: flex;
          flex-direction: column;
          gap: 8px;
          padding: 14px 18px 18px;
          border-top: 1px solid #d6deeb;
          background: #ffffff;
        }
        .status {
          min-height: 18px;
          color: #526173;
          font-size: 12px;
        }
        .status.error {
          color: #b42318;
        }
        pre {
          overflow: auto;
          flex: 1;
          min-height: 120px;
          margin: 0;
          border: 1px solid #d6deeb;
          border-radius: 8px;
          background: #f8fafc;
          color: #17202a;
          font: 13px/1.52 ui-monospace, SFMono-Regular, Menlo, Consolas, monospace;
          white-space: pre-wrap;
          padding: 11px;
        }
      </style>
      <main class="workspace">
        <header class="toolbar">
          <div>
            <h1 id="heading">Crop soal</h1>
            <p id="sourceTitle">Pilih area soal yang mau dikirim.</p>
          </div>
          <div class="toolbar-actions">
            <button id="closeOverlay" class="secondary" type="button">Close</button>
            <button id="resetCrop" class="secondary" type="button">Reset</button>
            <button id="sendToAi" class="primary" type="button">Ask AI</button>
          </div>
        </header>
        <section class="stage">
          <canvas id="canvas"></canvas>
        </section>
        <section class="result">
          <div class="result-head">
            <h2>Output</h2>
            <button id="copyAnswer" class="secondary small" type="button">Copy</button>
          </div>
          <p id="status" class="status" role="status"></p>
          <pre id="answer">${DEFAULT_OUTPUT}</pre>
        </section>
      </main>
    `;
  }
})();
