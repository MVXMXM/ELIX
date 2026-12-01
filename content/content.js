(() => {
  const HOST_ID = "elix-root";
  const LEVELS = ["5", "10", "15", "20"];
  const DEFAULT_LEVEL = "5";
  const PERSONA_SUGGESTIONS = ["a designer", "a french guy", "a cat"];
  const reducedMotion = window.matchMedia("(prefers-reduced-motion: reduce)");
  const OVERLAY_FADE_MS = 220;
  const LOADER_FADE_MS = 150;
  const RESPONSE_REVEAL_MS = 28;
  // In-page highlight menus mount after mouseup; wait before placing the chip.
  const MENU_WAIT_MS = 220;
  const MENU_LATE_MS = 180;
  const TIP_GAP = 8;
  const MENU_PROXIMITY = 64;
  const VIEW_MARGIN = 8;
  const TEXT_HIGHLIGHT_PADDING = 2;
  // A long highlight already carries its meaning. Shorter ones get a passage.
  const CONTEXT_SKIP_AT = 280;
  const CONTEXT_CAP = 400;
  const CONTEXT_FETCH = 700;
  const CONTEXT_WIDEN_BELOW = 80;
  const CONTEXT_MIN_EXTRA = 12;
  const CONTEXT_BLOCK_SELECTOR =
    "p, li, h1, h2, h3, h4, h5, h6, blockquote, td, th, figcaption, dd, dt, pre, caption";

  let host = null;
  let shadow = null;
  let promptBar = null;
  let renderAgeSelector;
  let selectedLevel = "";
  let lastNumberedLevel = DEFAULT_LEVEL;
  let placeholderTimer;
  let output = null;
  let addApiKey = null;
  let scrim = null;
  let veil = null;
  let marks = null;
  let focusCatcher = null;
  let tip = null;
  let lastText = "";
  let lastImage = "";
  let mediaEnabled = false;
  const cursorTrail = [];
  let captureSession = null;
  let captureLayer = null;
  let capturePreview = null;
  let captureSourceRect = null;
  let lastContext = "";
  let lastRect = null;
  let lastHoles = [];
  let lastRange = null;
  let showTimer = null;
  let menuObserver = null;
  let watchedNodes = [];
  let tipSize = { width: 56, height: 28 };
  let scrollLocked = false;
  let pinningScroll = false;
  let savedScrollX = 0;
  let savedScrollY = 0;
  let explainPort = null;
  let loaderExit = null;
  let responseRevealTimer;
  let responseText = "";
  let overlayFadeTimer = null;
  let explainDefaults = { defaultLevel: DEFAULT_LEVEL, defaultFreeform: "" };
  let hasStoredKey = false;
  let hasDataConsent = false;

  function canExplain() {
    return hasStoredKey && hasDataConsent;
  }

  function isEventFromUi(event) {
    if (!host) return false;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.includes(host) || event.target === host;
  }

  function isOverlayOpen() {
    return Boolean(promptBar && !promptBar.classList.contains("hidden"));
  }

  function isTipOpen() {
    return Boolean(tip && !tip.classList.contains("hidden"));
  }

  function isOtherInputEvent(event) {
    if (!promptBar) return false;
    const input = promptBar.querySelector(".other input");
    if (!input) return false;
    const path = typeof event.composedPath === "function" ? event.composedPath() : [];
    return path.includes(input) || shadow?.activeElement === input;
  }

  function isScrollKey(event) {
    if (event.ctrlKey || event.metaKey || event.altKey) return false;
    return (
      event.key === " " ||
      event.key === "PageDown" ||
      event.key === "PageUp" ||
      event.key === "ArrowDown" ||
      event.key === "ArrowUp" ||
      event.key === "ArrowLeft" ||
      event.key === "ArrowRight" ||
      event.key === "Home" ||
      event.key === "End"
    );
  }

  function insertOtherSpace() {
    const input = promptBar?.querySelector(".other input");
    if (!input || input.disabled) return;
    const start = input.selectionStart ?? input.value.length;
    const end = input.selectionEnd ?? start;
    input.setRangeText(" ", start, end, "end");
  }

  function stopHostKeys(event) {
    if (event.type === "keydown" && event.key === "Escape" && (captureSession || isOverlayOpen())) {
      event.preventDefault();
      event.stopPropagation();
      if (captureSession) {
        cancelMediaCapture(true);
        return;
      }
      if (!closeOtherOnEscape()) hideOverlay();
      return;
    }

    if (!isOverlayOpen() && !scrollLocked) {
      return;
    }
    if (event.isComposing || event.keyCode === 229) {
      return;
    }

    // Enter and Space are composed, so a page capture listener would act on
    // them before the Other field's own handler runs.
    if (isOtherInputEvent(event) && event.key === "Enter") {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.type === "keydown") {
        submitOther();
      }
      return;
    }

    if (isOtherInputEvent(event) && event.key === " ") {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
      if (event.type === "keydown") {
        insertOtherSpace();
      }
      return;
    }

    if (event.key === " " && shadow?.activeElement?.matches(".age-selector button, .add-api-key")) {
      event.stopImmediatePropagation();
      return;
    }

    if (!isOtherInputEvent(event) && isScrollKey(event)) {
      event.preventDefault();
      event.stopPropagation();
      event.stopImmediatePropagation();
    }
  }

  function preventPageScroll(event) {
    if (event.composedPath().includes(output)) return;
    event.preventDefault();
  }

  function pinScroll() {
    if (!scrollLocked || pinningScroll) {
      return;
    }
    if (window.scrollX === savedScrollX && window.scrollY === savedScrollY) {
      return;
    }
    pinningScroll = true;
    window.scrollTo({ left: savedScrollX, top: savedScrollY, behavior: "instant" });
    pinningScroll = false;
  }

  function syncOverlayToSelection() {
    if (!isOverlayOpen() || !lastRange) return;
    try {
      const rect = boxFromRect(lastRange.getBoundingClientRect());
      if (!rect.width && !rect.height) return;
      const holes = [...lastRange.getClientRects()]
        .map(boxFromRect)
        .filter((box) => box.width && box.height);
      lastRect = rect;
      lastHoles = holes.length ? holes : [rect];
      updateSpotlight();
      positionOverlay(lastRect);
    } catch {
      // Range can detach if the host page rewrites the highlighted nodes.
    }
  }

  function lockScroll() {
    if (scrollLocked) return;

    scrollLocked = true;
    savedScrollX = window.scrollX;
    savedScrollY = window.scrollY;

    // Keep the page's native scrollbar and layout in place while the overlay is open.
    document.addEventListener("wheel", preventPageScroll, { capture: true, passive: false });
    document.addEventListener("touchmove", preventPageScroll, { capture: true, passive: false });
  }

  function unlockScroll() {
    if (!scrollLocked) return;

    pinScroll();
    scrollLocked = false;
    document.removeEventListener("wheel", preventPageScroll, true);
    document.removeEventListener("touchmove", preventPageScroll, true);
  }

  function ensureUi() {
    if (host && document.documentElement.contains(host)) {
      return;
    }

    host = document.createElement("div");
    host.id = HOST_ID;
    host.style.all = "initial";
    host.style.position = "fixed";
    host.style.zIndex = "2147483647";
    host.style.top = "0";
    host.style.left = "0";
    host.style.width = "0";
    host.style.height = "0";

    shadow = host.attachShadow({ mode: "open" });
    shadow.innerHTML = `
      <style>
        :host {
          --font-archivo: "ELIX Archivo";
          --font-inter: "ELIX Inter";
          --font-sans: var(--font-archivo), sans-serif;
          --surface: #fcfcfc;
          --background-alt: #f1f5f9;
          --hairline: #e2e8f0;
          --border: #cad5e2;
          --muted: #62748e;
          --foreground: #0f172b;
          --slate-950: #020618;
          --accent: #00bbff;
          --crop-wash: rgb(255 255 255 / 75%);
          --crop-wash-gradient: radial-gradient(circle, rgb(255 255 255 / 80%), transparent 75%);
        }

        :host, * { box-sizing: border-box; }

        .scrim {
          position: fixed;
          inset: 0;
          pointer-events: none;
          cursor: default;
        }

        .veil {
          position: fixed;
          inset: 0;
          pointer-events: auto;
          background: rgba(255, 255, 255, 0);
          backdrop-filter: blur(0);
          -webkit-backdrop-filter: blur(0);
          -webkit-mask-repeat: no-repeat;
          mask-repeat: no-repeat;
          -webkit-mask-size: 100% 100%;
          mask-size: 100% 100%;
          -webkit-mask-source-type: luminance;
          mask-mode: luminance;
          transition:
            background ${OVERLAY_FADE_MS}ms ease,
            backdrop-filter ${OVERLAY_FADE_MS}ms ease,
            -webkit-backdrop-filter ${OVERLAY_FADE_MS}ms ease;
        }

        .scrim.open .veil {
          background: rgba(255, 255, 255, 0.58);
          backdrop-filter: blur(14px);
          -webkit-backdrop-filter: blur(14px);
        }

        .marks {
          position: fixed;
          inset: 0;
          pointer-events: none;
        }

        .mark {
          position: fixed;
          background: color-mix(in srgb, var(--accent) 28%, transparent);
        }

        .scrim.open:has(.capture-preview) .veil,
        .scrim.open:has(.capture-preview) .veil::after {
          transition-duration: 300ms;
        }

        .scrim.from-cropper .veil {
          background: var(--crop-wash);
          backdrop-filter: blur(0);
          -webkit-backdrop-filter: blur(0);
          transition: none;
        }

        .cropper {
          position: fixed;
          inset: 0;
          z-index: 10;
          cursor: crosshair;
          touch-action: none;
          user-select: none;
          overflow: hidden;
        }

        .cropper-screenshot, .cropper-wash {
          position: absolute;
          inset: 0;
          width: 100%;
          height: 100%;
          pointer-events: none;
        }

        .cropper-wash {
          background: var(--crop-wash);
          transition: opacity 380ms ease-out;
        }

        .cropper-wash::after,
        .veil::after {
          content: "";
          position: absolute;
          inset: 0;
          background: var(--crop-wash-gradient);
          pointer-events: none;
        }

        .veil::after {
          opacity: 0;
          transition: opacity ${OVERLAY_FADE_MS}ms ease;
        }

        .scrim.from-cropper .veil::after {
          opacity: 1;
          transition: none;
        }

        .cropper-guide {
          position: absolute;
          top: 50%;
          left: 50%;
          translate: -50% -50%;
          display: flex;
          flex-direction: column;
          align-items: center;
          gap: 24px;
          width: max-content;
          max-width: calc(100% - 32px);
          margin: 0;
          color: var(--slate-950);
          font: 700 16px/1.75 var(--font-inter), sans-serif;
          letter-spacing: 0;
          text-align: center;
          text-wrap: balance;
          pointer-events: none;
          transition: opacity 320ms ease-out, transform 360ms ease-out, visibility 320ms;
        }

        .cropper-guide svg {
          width: 108px;
          height: 36px;
          flex: none;
          color: var(--accent);
          stroke-width: 2;
        }

        .cropper-cancel-hint {
          display: inline-flex;
          align-items: center;
          gap: 4px;
          font: 13px/1.4 var(--font-inter), sans-serif;
        }

        .cropper-guide.is-drawing {
          opacity: 0;
          transform: translateY(-6px);
          visibility: hidden;
          transition-duration: 120ms;
        }

        @starting-style {
          .cropper-wash { opacity: 0; }
          .cropper-guide {
            opacity: 0;
            transform: translateY(8px);
          }
        }

        @media (prefers-reduced-motion: reduce) {
          .cropper-wash, .cropper-guide { transition: none; }
        }

        .cropper-selection {
          position: absolute;
          outline: 2px solid var(--accent);
          outline-offset: -2px;
          pointer-events: none;
        }

        .capture-preview {
          position: fixed;
          border-radius: 10px;
          transform-origin: top left;
          outline: 2px solid var(--accent);
          outline-offset: -2px;
          box-shadow: 0 8px 28px rgb(15 23 43 / 26%);
          pointer-events: none;
          opacity: 0;
          scale: 0.94;
        }

        .scrim.open .capture-preview {
          opacity: 1;
          scale: 1;
        }

        @media (prefers-reduced-motion: no-preference) {
          .scrim:not(.open) .capture-preview {
            transition: opacity ${OVERLAY_FADE_MS}ms ease, scale ${OVERLAY_FADE_MS}ms ease;
          }
        }

        .focus-catcher {
          position: fixed;
          background: transparent;
        }

        .prompt-bar,
        .output {
          position: fixed;
          z-index: 1;
          color: var(--foreground);
          font: 14px/1.4 var(--font-sans);
          opacity: 0;
          transform: translateY(4px);
          transition:
            opacity ${OVERLAY_FADE_MS}ms ease,
            transform ${OVERLAY_FADE_MS}ms ease;
        }

        .prompt-bar.open,
        .output.open {
          opacity: 1;
          transform: none;
        }

        .prompt-bar {
          display: flex;
          flex-wrap: wrap;
          align-items: center;
          gap: 8px 6px;
          max-width: min(560px, calc(100vw - 24px));
        }

        .prompt {
          margin: 0;
          color: #45556c;
          font: 400 14px/14px "ELIX Inter", sans-serif;
        }

        .choices {
          position: relative;
          display: flex;
          align-items: center;
          min-width: 0;
          max-width: 100%;
          height: 30px;
          width: max-content;
          border: 1px solid #e2e8f0;
          border-radius: 40px;
          interpolate-size: allow-keywords;
          transition: width 400ms cubic-bezier(0.22, 1, 0.36, 1), border-color 240ms ease;
        }

        .prompt-bar.key-setup > * { display: none; }

        .choices:has(.other.open) {
          width: 225px;
          border-color: rgb(0 187 255 / 50%);
        }

        .levels {
          flex: none;
        }

        .levels,
        .other {
          transition: opacity 180ms ease, transform 400ms cubic-bezier(0.22, 1, 0.36, 1), visibility 0s;
        }

        .choices:has(.other.open) .levels {
          opacity: 0;
          transform: translateX(4px) scale(0.98);
          visibility: hidden;
          transition-delay: 0s, 0s, 180ms;
          pointer-events: none;
        }

        .levels .age-selector .segmented-controller {
          --background-alt: #e2e8f0;
          gap: 2px;
          padding: 2px;
        }

        .age-selector .segmented-controller :is(.segmented-controller-button, .segmented-controller-label) {
          padding: 5px 8px;
        }

        .age-selector .segmented-controller .segmented-controller-button[aria-pressed="false"] {
          color: #62748e;
        }

        .age-selector .segmented-controller .segmented-controller-indicator {
          background: #45556c;
        }

        .age-selector .segmented-controller:not(:has(button[aria-pressed="true"])) .segmented-controller-indicator {
          visibility: hidden;
        }

        .other button {
          appearance: none;
          display: inline-flex;
          align-items: center;
          justify-content: center;
          width: 22px;
          height: 22px;
          padding: 0;
          border: 0;
          border-radius: 50%;
          background: #00bbff;
          color: white;
          cursor: pointer;
          flex: none;
        }

        .other button:hover {
          background: #00aeea;
        }

        .other button:focus-visible {
          outline: 2px solid var(--foreground);
          outline-offset: 2px;
        }

        .persona-segment-label {
          /* The indicator uses rounded button dimensions. Keep both text boxes the same width. */
          flex: none;
          margin-block: -1px;
          padding-block: 1px;
          max-width: clamp(48px, calc(100vw - 174px), 11rem);
          overflow: hidden;
          text-overflow: ellipsis;
          white-space: nowrap;
        }

        .other {
          display: flex;
          position: absolute;
          inset: 0;
          align-items: center;
          gap: 4px;
          padding: 1px 3px 1px 8px;
          opacity: 0;
          transform: translateX(-4px) scale(0.98);
          visibility: hidden;
          transition-delay: 0s, 0s, 180ms;
          pointer-events: none;
        }

        .other.open {
          opacity: 1;
          transform: none;
          visibility: visible;
          transition-delay: 0s;
          pointer-events: auto;
        }

        .other input {
          flex: 1 1 auto;
          width: 0;
          height: 24px;
          min-width: 0;
          border: 0;
          background: transparent;
          padding: 0;
          outline: none;
          color: #45556c;
          caret-color: #00bbff;
          font: 400 14px/14px "ELIX Inter", sans-serif;
          text-overflow: ellipsis;
        }

        .other input::placeholder {
          color: #90a1b9;
          opacity: 1;
        }

        @media (prefers-reduced-motion: reduce) {
          .choices, .levels, .other { transition: none; }
        }

        .output {
          max-width: min(420px, calc(100vw - 24px));
          max-height: min(48vh, 420px);
          overflow: auto;
          overscroll-behavior: contain;
          font: 16px/1.75 var(--font-sans);
        }

        .result, .error {
          white-space: pre-wrap;
        }

        .result { font: 400 16px/26px "ELIX Inter", var(--font-sans); }
        .result.missing-api-key { text-wrap: balance; }
        .error { color: #b42318; }

        .add-api-key {
          appearance: none;
          display: flex;
          align-items: center;
          justify-content: center;
          gap: 8px;
          margin-top: 12px;
          border: 1px solid transparent;
          border-radius: 40px;
          padding: 13px 22px;
          padding-inline-start: 17px;
          font: 500 14px/1 var(--font-inter), sans-serif;
          letter-spacing: normal;
          color: #fff;
          background: #1a1a1a;
          cursor: pointer;
          transition: background 0.2s, opacity 0.2s, transform 0.1s;
        }

        .add-api-key:not(:disabled):hover { background: #333; }
        .add-api-key:not(:disabled):active { transform: translateY(1px); }
        .add-api-key:disabled { opacity: 0.35; cursor: not-allowed; }
        .add-api-key-icon {
          display: grid;
          place-items: center;
          width: 24px;
          height: 24px;
          flex-shrink: 0;
          pointer-events: none;
        }
        .add-api-key-icon svg {
          width: 16px;
          height: 16px;
          fill: none;
          stroke: currentColor;
          stroke-width: 2;
          stroke-linecap: round;
          stroke-linejoin: round;
        }
        @media (prefers-reduced-motion: no-preference) {
          .status:not(.hidden), .result:not(.hidden) {
            animation: elix-output-in ${LOADER_FADE_MS}ms ease-out;
          }
        }

        @keyframes elix-output-in {
          from { opacity: 0; }
          to { opacity: 1; }
        }

        .tip {
          position: fixed;
          appearance: none;
          border: 1px solid transparent;
          background: var(--accent);
          color: #fff;
          padding: 7px 10px;
          border-radius: 999px;
          box-shadow: 0 8px 24px rgba(0, 0, 0, 0.4);
          cursor: pointer;
          user-select: none;
        }

        .tip svg {
          display: block;
          width: 36px;
          height: 12px;
        }

        .tip:hover {
          background: #00aeea;
        }

        .tip:focus-visible {
          outline: 2px solid var(--foreground);
          outline-offset: 2px;
        }

        @keyframes elix-tip-in {
          from { opacity: 0; transform: translateY(3px); }
          to { opacity: 1; transform: none; }
        }

        .tip:not(.hidden) {
          animation: elix-tip-in 140ms ease-out;
        }

        .hidden { display: none !important; }
      </style>

      <div class="scrim hidden" part="scrim">
        <div class="veil"></div>
        <div class="marks"></div>
      </div>
      <div class="focus-catcher hidden"></div>
      <button type="button" class="tip hidden" aria-label="Explain with ELIX">
        <!-- Keep the inline paths in sync with icons/elix-wordmark.svg. -->
        <svg aria-hidden="true" focusable="false" viewBox="0 0 71.5 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round">
          <!-- E -->
          <path d="M16 4.965A4 4 0 0 0 12.136 2H6a4 4 0 0 0-4 4v3a3 3 0 0 0 3 3h7M5 12a3 3 0 0 0-3 3v3a4 4 0 0 0 4 4H12.136A4 4 0 0 0 16 19.035"/>
          <!-- L -->
          <path d="M22 2v16a4 4 0 0 0 4 4H30.136A4 4 0 0 0 34 19.035"/>
          <!-- I · Lucide Text Cursor -->
          <g transform="translate(32)">
            <path d="M17 22h-1a4 4 0 0 1-4-4V6a4 4 0 0 1 4-4h1"/>
            <path d="M7 22h1a4 4 0 0 0 4-4"/>
            <path d="M7 2h1a4 4 0 0 1 4 4"/>
          </g>
          <!-- X -->
          <path d="M55.5 2v2c0 3.5 3.5 5.75 7 8s7 4.5 7 8v2M69.5 2v2c0 3.5-3.5 5.75-7 8S55.5 16.5 55.5 20v2"/>
        </svg>
      </button>

      <div class="prompt-bar hidden">
        <p class="prompt">Explain like I'm</p>
        <div class="choices">
          <div class="levels"><div class="age-selector"></div></div>
          <div class="other" inert>
            <input type="text" aria-label="Persona or audience" />
            <button type="button" data-action="accept-other" aria-label="Accept">
              <svg viewBox="0 0 16 16" width="12" height="12" aria-hidden="true" focusable="false">
                <path fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" d="M3.5 8.5 6.5 11.5 12.5 4.5"/>
              </svg>
            </button>
          </div>
        </div>
      </div>
      <div class="output hidden">
        <div class="status hidden"></div>
        <div class="result hidden"></div>
        <button class="add-api-key hidden" type="button">
          <span class="add-api-key-icon" aria-hidden="true">
            <svg viewBox="0 0 24 24" aria-hidden="true" focusable="false">
              <path d="M2.586 17.414A2 2 0 0 0 2 18.828V21a1 1 0 0 0 1 1h3a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h1a1 1 0 0 0 1-1v-1a1 1 0 0 1 1-1h.172a2 2 0 0 0 1.414-.586l.814-.814a6.5 6.5 0 1 0-4-4z"/>
              <circle cx="16.5" cy="7.5" r=".5" fill="currentColor"/>
            </svg>
          </span>
          Add API key
        </button>
        <div class="error hidden"></div>
      </div>
    `;

    scrim = shadow.querySelector(".scrim");
    veil = shadow.querySelector(".veil");
    marks = shadow.querySelector(".marks");
    focusCatcher = shadow.querySelector(".focus-catcher");
    tip = shadow.querySelector(".tip");
    promptBar = shadow.querySelector(".prompt-bar");
    output = shadow.querySelector(".output");
    addApiKey = output.querySelector(".add-api-key");
    addApiKey.addEventListener("click", openApiKeyEditor);

    // Wrapping can change the bar's height while the pill animates.
    let barHeight = promptBar.offsetHeight;
    new ResizeObserver(() => {
      const height = promptBar.offsetHeight;
      if (height === barHeight) return;
      barHeight = height;
      if (isOverlayOpen() && lastRect) positionOverlay(lastRect, true);
    }).observe(promptBar);

    const levels = shadow.querySelector(".levels");

    ElixAgeSelector.mountLoader(output.querySelector(".status"));
    renderAgeSelector = ElixAgeSelector.mount(levels.querySelector(".age-selector"), LEVELS, onLevelChange);
    syncAgeSelector();

    scrim.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    scrim.addEventListener("click", () => hideOverlay());

    focusCatcher.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    focusCatcher.addEventListener("click", () => hideOverlay());

    // Keep clicks in the overlay from placing a caret on the page.
    const swallowMouse = (event) => {
      event.preventDefault();
      event.stopPropagation();
    };
    promptBar.addEventListener("mousedown", swallowMouse);
    output.addEventListener("mousedown", (event) => {
      if (addApiKey.contains(event.target)) event.stopPropagation();
      else swallowMouse(event);
    });

    promptBar.addEventListener("click", onPromptClick);

    for (const type of ["keydown", "keyup", "keypress"]) {
      shadow.addEventListener(type, (event) => {
        event.stopPropagation();
      });
    }

    const otherInput = promptBar.querySelector(".other input");
    otherInput.addEventListener("keydown", (event) => {
      if (event.key !== "Enter" || event.isComposing || event.keyCode === 229) {
        return;
      }
      event.preventDefault();
      event.stopPropagation();
      submitOther();
    });
    otherInput.addEventListener("keyup", (event) => event.stopPropagation());
    otherInput.addEventListener("keypress", (event) => event.stopPropagation());
    otherInput.addEventListener("focus", () => pinScroll());

    // Allow typing in the freeform field (mousedown preventDefault would block focus).
    otherInput.addEventListener("mousedown", (event) => {
      event.stopPropagation();
    });
    tip.addEventListener("mousedown", (event) => {
      event.preventDefault();
      event.stopPropagation();
    });
    tip.addEventListener("click", (event) => {
      event.preventDefault();
      event.stopPropagation();
      openOverlay();
    });

    document.documentElement.appendChild(host);
    measureTip();
  }

  function measureTip() {
    if (!tip) return;
    tip.classList.remove("hidden");
    tip.style.visibility = "hidden";
    tip.style.top = "0px";
    tip.style.left = "0px";
    tipSize = {
      width: Math.max(44, Math.ceil(tip.offsetWidth)),
      height: Math.max(24, Math.ceil(tip.offsetHeight)),
    };
    tip.style.visibility = "";
    tip.classList.add("hidden");
  }

  function holeFromRect(rect) {
    const top = Math.max(0, rect.top);
    const left = Math.max(0, rect.left);
    const right = Math.min(window.innerWidth, rect.right);
    const bottom = Math.min(window.innerHeight, rect.bottom);

    return {
      top,
      left,
      right,
      bottom,
      width: Math.max(0, right - left),
      height: Math.max(0, bottom - top),
    };
  }

  function updateSpotlight() {
    const rects = (lastHoles.length ? lastHoles : lastRect ? [lastRect] : [])
      // Range rects measure text advances. Glyphs can paint beyond those edges.
      .map((rect) => holeFromRect(lastRange ? inflate(rect, TEXT_HIGHLIGHT_PADDING) : rect))
      .filter((hole) => hole.width > 0 && hole.height > 0);
    const { width: vw, height: vh } = veil.getBoundingClientRect();
    const cuts = (capturePreview ? [] : rects)
      .map(({ top, left, width, height }) =>
        `<rect x="${left}" y="${top}" width="${width}" height="${height}" fill="black"/>`
      )
      .join("");
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="${vw}" height="${vh}" viewBox="0 0 ${vw} ${vh}">` +
      `<rect width="100%" height="100%" fill="white"/>` +
      cuts +
      `</svg>`;
    const mask = `url("data:image/svg+xml,${encodeURIComponent(svg)}")`;
    veil.style.webkitMaskImage = mask;
    veil.style.maskImage = mask;
    paintMarks(capturePreview ? [] : rects);

    const bounds = lastRect ? holeFromRect(lastRect) : rects[0];
    if (!bounds) return;

    Object.assign(focusCatcher.style, {
      top: `${Math.round(bounds.top)}px`,
      left: `${Math.round(bounds.left)}px`,
      width: `${Math.round(bounds.width)}px`,
      height: `${Math.round(bounds.height)}px`,
    });
  }

  function paintMarks(rects) {
    if (!marks) return;

    while (marks.children.length > rects.length) {
      marks.lastElementChild.remove();
    }

    rects.forEach((hole, index) => {
      let mark = marks.children[index];
      if (!mark) {
        mark = document.createElement("div");
        mark.className = "mark";
        marks.appendChild(mark);
      }
      Object.assign(mark.style, {
        top: `${hole.top}px`,
        left: `${hole.left}px`,
        width: `${hole.width}px`,
        height: `${hole.height}px`,
      });
    });
  }

  function clearPageSelection() {
    const selection = window.getSelection();
    if (selection && !selection.isCollapsed) {
      selection.removeAllRanges();
    }
  }

  function fadeOpen(el) {
    if (!el) return;
    if (!el.classList.contains("hidden") && el.classList.contains("open")) {
      return;
    }
    el.classList.remove("hidden");
    el.classList.remove("open");
    void el.offsetWidth;
    el.classList.add("open");
  }

  function cancelLoaderExit() {
    loaderExit?.cancel();
    loaderExit = null;
  }

  function hideLoader() {
    cancelLoaderExit();
    output.querySelector(".status").classList.add("hidden");
  }

  function showLoader() {
    cancelLoaderExit();
    output.querySelector(".status").classList.remove("hidden");
    output.querySelector(".result").classList.add("hidden");
    output.querySelector(".error").classList.add("hidden");
    fadeOpen(output);
  }

  function clearOutput() {
    promptBar.classList.remove("key-setup");
    hideLoader();
    const result = output.querySelector(".result");
    result.classList.add("hidden");
    result.classList.remove("missing-api-key");
    result.textContent = "";
    addApiKey.classList.add("hidden");
    output.querySelector(".error").classList.add("hidden");
  }

  function showMissingApiKey() {
    setOtherOpen(false);
    clearOutput();
    promptBar.classList.add("key-setup");
    const result = output.querySelector(".result");
    result.textContent = "Before ELIX can explain this, you’ll need to add an OpenAI key.";
    result.classList.add("missing-api-key");
    result.classList.remove("hidden");
    addApiKey.classList.remove("hidden");
    fadeOpen(output);
    positionOverlay(lastRect, true);
  }

  async function openApiKeyEditor() {
    const error = output.querySelector(".error");
    error.classList.add("hidden");
    addApiKey.disabled = true;
    try {
      const opened = await chrome.runtime.sendMessage({ type: "ELIX_OPEN_API_KEY" });
      if (!opened) throw new Error("API key editor unavailable");
    } catch {
      if (isOverlayOpen() && !canExplain()) {
        error.textContent = "Could not open the API key editor. Try again.";
        error.classList.remove("hidden");
      }
    } finally {
      addApiKey.disabled = false;
    }
  }

  function cancelResponseReveal() {
    clearTimeout(responseRevealTimer);
    responseRevealTimer = undefined;
    responseText = "";
  }

  function revealResponseText() {
    clearTimeout(responseRevealTimer);
    responseRevealTimer = undefined;
    const result = output.querySelector(".result");
    if (reducedMotion.matches) {
      result.textContent = responseText;
      return;
    }

    const pending = responseText.slice(result.textContent.length);
    if (!pending) return;
    // Reveal whole words quickly and increase the batch size when chunks arrive in a burst.
    const target = Math.ceil(pending.length * 0.08);
    let end = 0;
    for (const [word] of pending.matchAll(/\S+\s*|\s+/g)) {
      end += word.length;
      if (end >= target) break;
    }
    result.textContent += pending.slice(0, end);
    responseRevealTimer = setTimeout(revealResponseText, RESPONSE_REVEAL_MS);
  }

  function showResult(text) {
    responseText = text;
    const status = output.querySelector(".status");
    const result = output.querySelector(".result");
    if (reducedMotion.matches || status.classList.contains("hidden")) {
      hideLoader();
      if (reducedMotion.matches || responseRevealTimer === undefined) revealResponseText();
      result.classList.remove("hidden");
      return;
    }
    if (loaderExit) return;

    const exit = status.animate([{ opacity: getComputedStyle(status).opacity }, { opacity: 0 }], {
      duration: LOADER_FADE_MS,
      easing: "ease-in",
      fill: "forwards",
    });
    loaderExit = exit;
    exit.onfinish = () => {
      if (loaderExit !== exit) return;
      hideLoader();
      revealResponseText();
      result.classList.remove("hidden");
    };
  }

  function showError(text) {
    cancelResponseReveal();
    const result = output.querySelector(".result");
    const error = output.querySelector(".error");
    fadeOpen(output);
    hideLoader();
    result.classList.add("hidden");
    error.textContent = text;
    error.classList.remove("hidden");
  }

  function abortExplain() {
    cancelResponseReveal();
    if (!explainPort) return;
    const port = explainPort;
    explainPort = null;
    try {
      port.disconnect();
    } catch {
      // Port may already be gone if the worker went idle mid-stream.
    }
  }

  function requestExplain(level, freeform) {
    if (!canExplain()) {
      showMissingApiKey();
      return;
    }

    if (!lastText.trim() && !lastImage) {
      showError("No text or image captured from the selection.");
      return;
    }

    abortExplain();
    output.querySelector(".result").textContent = "";
    showLoader();

    let port;
    try {
      port = chrome.runtime.connect({ name: "elix-explain" });
    } catch (error) {
      showError(error?.message || String(error));
      return;
    }

    explainPort = port;
    let explanation = "";

    port.onMessage.addListener((message) => {
      if (port !== explainPort) return;

      if (message.type === "chunk") {
        explanation += message.text;
        if (explanation.trim()) showResult(explanation);
        return;
      }

      if (message.type === "done") {
        if (!explanation.trim()) {
          showError("The model returned an empty response.");
        }
        explainPort = null;
        try {
          port.disconnect();
        } catch {
          // Already closed after the final chunk.
        }
        return;
      }

      if (message.type === "error") {
        showError(message.error || "Something went wrong.");
        explainPort = null;
        try {
          port.disconnect();
        } catch {
          // Already closed after the error.
        }
      }
    });

    port.onDisconnect.addListener(() => {
      if (port !== explainPort) return;
      explainPort = null;
      const err = chrome.runtime.lastError?.message;
      if (err || !explanation.trim()) showError(err || "The response was interrupted. Try again.");
    });

    port.postMessage({
      type: "ELIX_EXPLAIN",
      payload: { text: lastText, imageDataUrl: lastImage || undefined, context: lastContext, level, freeform },
    });
  }

  function normalizeLevel(level) {
    if (LEVELS.includes(String(level))) return String(level);
    if (level === "other") return "other";
    return DEFAULT_LEVEL;
  }

  function markSelectedLevel(level) {
    if (!promptBar) return;
    selectedLevel = normalizeLevel(level);
    syncAgeSelector();
  }

  async function refreshExplainDefaults() {
    try {
      const stored = await chrome.storage.sync.get({
        defaultLevel: DEFAULT_LEVEL,
        defaultFreeform: "",
        apiKey: "",
        dataConsent: false,
        mediaEnabled: false,
      });
      explainDefaults = {
        defaultLevel: normalizeLevel(stored.defaultLevel),
        defaultFreeform: String(stored.defaultFreeform || ""),
      };
      setMediaEnabled(stored.mediaEnabled);
      hasStoredKey = Boolean(String(stored.apiKey || "").trim());
      hasDataConsent = stored.dataConsent === true;
    } catch {
      // Keep the in-memory default if extension storage is unavailable.
    }

    if (isOverlayOpen()) {
      startDefaultExplain();
    }
  }

  function savedPersona() {
    return String(explainDefaults.defaultFreeform || "").trim();
  }

  function otherSegment() {
    return promptBar?.querySelector(".age-selector button[aria-expanded]");
  }

  function syncAgeSelector() {
    if (!renderAgeSelector) return;
    const expanded = promptBar.querySelector(".other").classList.contains("open");
    renderAgeSelector(selectedLevel, savedPersona(), expanded);
  }

  function saveLevel(level, freeform) {
    const normalized = normalizeLevel(level);
    if (normalized === "other") {
      const persona = String(freeform || "").trim();
      explainDefaults = { defaultLevel: "other", defaultFreeform: persona };
      const write = chrome.storage?.sync?.set?.({ defaultLevel: "other", defaultFreeform: persona });
      if (write?.catch) write.catch(() => {});
      syncAgeSelector();
      return;
    }
    explainDefaults = { ...explainDefaults, defaultLevel: normalized };
    const write = chrome.storage?.sync?.set?.({ defaultLevel: normalized });
    if (write?.catch) write.catch(() => {});
  }

  function clearOther() {
    const changed = selectedLevel !== lastNumberedLevel;
    selectedLevel = lastNumberedLevel;
    explainDefaults = { defaultLevel: lastNumberedLevel, defaultFreeform: "" };
    const write = chrome.storage?.sync?.set?.({ ...explainDefaults });
    if (write?.catch) write.catch(() => {});
    setOtherOpen(false);
    promptBar.querySelector('.age-selector button[aria-pressed="true"]')?.focus({ preventScroll: true });
    if (changed) requestExplain(lastNumberedLevel);
  }

  function animatePersonaPlaceholder() {
    clearTimeout(placeholderTimer);
    const input = promptBar?.querySelector(".other.open input");
    if (!input) return;

    if (reducedMotion.matches) {
      input.placeholder = PERSONA_SUGGESTIONS[0];
      return;
    }

    let suggestion = 0;
    let length = 0;
    let deleting = false;
    input.placeholder = "";

    function tick() {
      if (!input.isConnected) return;
      const phrase = PERSONA_SUGGESTIONS[suggestion];
      length += deleting ? -1 : 1;
      input.placeholder = phrase.slice(0, length);

      let delay = deleting ? 40 : 75;
      if (length === phrase.length) {
        deleting = true;
        delay = 1200;
      } else if (length === 0) {
        deleting = false;
        suggestion = (suggestion + 1) % PERSONA_SUGGESTIONS.length;
        delay = 250;
      }

      placeholderTimer = setTimeout(tick, delay);
    }

    placeholderTimer = setTimeout(tick, 75);
  }

  function setOtherOpen(open) {
    const editor = promptBar.querySelector(".other");
    editor.classList.toggle("open", open);
    editor.inert = !open;
    syncAgeSelector();
    animatePersonaPlaceholder();
  }

  function closeOtherOnEscape() {
    if (!promptBar.querySelector(".other.open")) return false;
    setOtherOpen(false);
    otherSegment()?.focus({ preventScroll: true });
    return true;
  }

  function openOtherEditor() {
    const input = promptBar.querySelector(".other input");
    input.value = savedPersona();
    setOtherOpen(true);
    queueMicrotask(() => {
      input.focus({ preventScroll: true });
      input.select();
    });
  }

  function startDefaultExplain() {
    syncAgeSelector();
    if (!canExplain()) {
      showMissingApiKey();
      return;
    }

    const level = normalizeLevel(explainDefaults.defaultLevel);
    markSelectedLevel(level);

    if (level === "other") {
      const freeform = savedPersona();
      if (freeform) {
        setOtherOpen(false);
        requestExplain("other", freeform);
      } else {
        openOtherEditor();
      }
      return;
    }

    requestExplain(level);
  }

  function submitOther() {
    const input = promptBar.querySelector(".other input");
    if (input.disabled) {
      return;
    }

    const value = input.value.trim();
    if (!value) {
      clearOther();
      return;
    }
    const changed = value !== savedPersona() || explainDefaults.defaultLevel !== "other";
    markSelectedLevel("other");
    saveLevel("other", value);
    setOtherOpen(false);
    otherSegment()?.focus({ preventScroll: true });
    if (changed) requestExplain("other", value);
  }

  function onLevelChange(level) {
    if (level === "other") {
      const saved = savedPersona();
      if (saved && selectedLevel !== "other") {
        markSelectedLevel("other");
        saveLevel("other", saved);
        requestExplain("other", saved);
      } else {
        openOtherEditor();
      }
      return;
    }

    setOtherOpen(false);
    lastNumberedLevel = level;
    markSelectedLevel(level);
    saveLevel(level, "");
    requestExplain(level);
  }

  function onPromptClick(event) {
    if (event.target.closest('button[data-action="accept-other"]')) submitOther();
  }

  function positionOverlay(rect, preserveLeft = false) {
    if (!promptBar || !rect) return;

    const gapAbove = 16 + (lastRange ? TEXT_HIGHLIGHT_PADDING : 0);
    const keySetup = promptBar.classList.contains("key-setup");
    const gapBelow = keySetup ? 0 : 10;
    const hole = holeFromRect(rect);

    promptBar.style.maxWidth = `${Math.min(560, window.innerWidth - VIEW_MARGIN * 2)}px`;

    const barWidth = promptBar.offsetWidth;
    const barHeight = promptBar.offsetHeight;
    const keySetupSpace = keySetup ? Math.min(output.scrollHeight, window.innerHeight * 0.48) : 0;
    const maxBarTop = Math.max(VIEW_MARGIN, window.innerHeight - barHeight - keySetupSpace - VIEW_MARGIN);
    const barTop = Math.min(Math.max(VIEW_MARGIN, hole.bottom + gapAbove), maxBarTop);

    const maxLeft = Math.max(VIEW_MARGIN, window.innerWidth - barWidth - VIEW_MARGIN);
    const barLeft = preserveLeft
      ? promptBar.offsetLeft
      : Math.min(Math.max(VIEW_MARGIN, hole.left), maxLeft);

    promptBar.style.top = `${Math.round(barTop)}px`;
    promptBar.style.left = `${Math.round(barLeft)}px`;

    const outMax = Math.min(420, window.innerWidth - VIEW_MARGIN * 2);
    const outTop = barTop + barHeight + gapBelow;
    output.style.maxWidth = `${outMax}px`;
    output.style.top = `${Math.round(outTop)}px`;
    output.style.left = `${Math.round(barLeft)}px`;
    output.style.maxHeight = `${Math.max(80, window.innerHeight - outTop - VIEW_MARGIN)}px`;
  }

  function hideTip() {
    if (!tip) return;
    tip.classList.add("hidden");
  }

  function hideOverlay() {
    if (!promptBar || promptBar.classList.contains("hidden")) return;

    abortExplain();
    cancelLoaderExit();
    clearTimeout(overlayFadeTimer);
    clearTimeout(placeholderTimer);

    scrim.classList.remove("open");
    promptBar.classList.remove("open");
    output.classList.remove("open");

    overlayFadeTimer = setTimeout(() => {
      promptBar.classList.add("hidden");
      output.classList.add("hidden");
      scrim.classList.add("hidden");
      focusCatcher.classList.add("hidden");

      promptBar.querySelector(".other input").value = "";
      selectedLevel = "";
      setOtherOpen(false);
      clearOutput();

      lastRect = null;
      lastHoles = [];
      lastRange = null;
      lastText = "";
      lastImage = "";
      capturePreview?.remove();
      capturePreview = null;
      captureSourceRect = null;
      lastContext = "";
      if (marks) marks.replaceChildren();
      cancelScheduledTip();
      hideTip();
      unlockScroll();
    }, OVERLAY_FADE_MS);
  }

  function boxFromRect(rect) {
    return {
      top: rect.top,
      left: rect.left,
      right: rect.right,
      bottom: rect.bottom,
      width: rect.width,
      height: rect.height,
    };
  }

  function inflate(rect, pad) {
    return {
      top: rect.top - pad,
      left: rect.left - pad,
      right: rect.right + pad,
      bottom: rect.bottom + pad,
      width: rect.width + pad * 2,
      height: rect.height + pad * 2,
    };
  }

  function overlaps(a, b) {
    return a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top;
  }

  function stopMenuWatch() {
    if (menuObserver) {
      menuObserver.disconnect();
      menuObserver = null;
    }
  }

  function startMenuWatch() {
    stopMenuWatch();
    watchedNodes = [];
    if (!document.documentElement) return;

    menuObserver = new MutationObserver((mutations) => {
      for (const mutation of mutations) {
        for (const node of mutation.addedNodes) {
          if (node.nodeType === Node.ELEMENT_NODE && watchedNodes.length < 48) {
            watchedNodes.push(node);
          }
        }
      }
    });
    menuObserver.observe(document.documentElement, { childList: true, subtree: true });
  }

  function cancelScheduledTip() {
    clearTimeout(showTimer);
    showTimer = null;
    stopMenuWatch();
  }

  function floatingRoot(el) {
    let current = el;

    while (current && current !== document.body && current !== document.documentElement) {
      if (current === host) return null;
      const style = getComputedStyle(current);
      // Sticky is almost always page chrome (headers, sidebars), not a highlight menu.
      if (style.position === "fixed" || style.position === "absolute") {
        return current;
      }
      current = current.parentElement;
    }

    return null;
  }

  function isInteractiveMenu(el) {
    if (
      el.matches(
        "button, [role='button'], [role='toolbar'], [role='menu'], [role='listbox'], [data-radix-popper-content-wrapper], [data-floating-ui-portal]"
      )
    ) {
      return true;
    }

    return Boolean(
      el.querySelector("button, [role='button'], [role='menuitem'], [role='toolbar']")
    );
  }

  function looksLikeSelectionMenu(el, selectionBox, range, { allowInert } = {}) {
    if (!el || el === document.documentElement || el === document.body) return false;
    if (el === host || host.contains(el)) return false;

    const style = getComputedStyle(el);
    if (
      style.display === "none" ||
      style.visibility === "hidden" ||
      Number(style.opacity) === 0
    ) {
      return false;
    }

    const pos = style.position;
    if (pos !== "fixed" && pos !== "absolute") {
      return false;
    }

    const rect = el.getBoundingClientRect();
    if (rect.width < 32 || rect.height < 18) return false;
    if (rect.width > 520 || rect.height > 160) return false;
    if (rect.width >= window.innerWidth * 0.8) return false;

    if (!overlaps(inflate(selectionBox, MENU_PROXIMITY), rect)) {
      return false;
    }

    if (range) {
      try {
        if (el.contains(range.commonAncestorContainer)) {
          return false;
        }
      } catch {
        // Range may detach after the selection changes.
      }
    }

    if (!allowInert && !isInteractiveMenu(el)) {
      return false;
    }

    return true;
  }

  function addMenuRect(el, selectionBox, range, bucket, options) {
    const root = floatingRoot(el) || el;
    if (!looksLikeSelectionMenu(root, selectionBox, range, options)) {
      return;
    }

    const rect = boxFromRect(root.getBoundingClientRect());
    const duplicate = bucket.some(
      (existing) =>
        Math.abs(existing.top - rect.top) < 2 &&
        Math.abs(existing.left - rect.left) < 2 &&
        Math.abs(existing.width - rect.width) < 2 &&
        Math.abs(existing.height - rect.height) < 2
    );
    if (!duplicate) {
      bucket.push(rect);
    }
  }

  function samplePoints(rect, line) {
    const cx = rect.left + rect.width / 2;
    const midY = rect.top + rect.height / 2;
    const points = [
      { x: cx, y: rect.top - 28 },
      { x: cx, y: rect.bottom + 28 },
      { x: rect.left - 28, y: midY },
      { x: rect.right + 28, y: midY },
      { x: line.right + 18, y: line.top - 18 },
      { x: line.right + 18, y: line.bottom + 18 },
      { x: cx, y: rect.top - 56 },
      { x: cx, y: rect.bottom + 56 },
    ];

    return points.filter(
      (point) =>
        point.x >= 0 &&
        point.y >= 0 &&
        point.x <= window.innerWidth &&
        point.y <= window.innerHeight
    );
  }

  function collectCompetingRects(captured) {
    const bucket = [];
    if (!captured) return bucket;

    const selectionBox = captured.rect;
    const range = captured.range;

    const semantic = document.querySelectorAll(
      "[role='toolbar'], [role='menu'], [data-radix-popper-content-wrapper], [data-floating-ui-portal]"
    );
    semantic.forEach((el) => addMenuRect(el, selectionBox, range, bucket));

    for (const point of samplePoints(selectionBox, captured.line)) {
      let stack = [];
      try {
        stack = document.elementsFromPoint(point.x, point.y);
      } catch {
        continue;
      }

      let counted = 0;
      for (const el of stack) {
        if (el === host || (host && host.contains(el))) continue;
        if (el === document.documentElement || el === document.body) continue;
        addMenuRect(el, selectionBox, range, bucket);
        counted += 1;
        if (counted >= 6) break;
      }
    }

    for (const node of watchedNodes) {
      if (!node.isConnected) continue;
      addMenuRect(node, selectionBox, range, bucket, { allowInert: true });
      if (typeof node.querySelectorAll === "function") {
        node
          .querySelectorAll("button, [role='toolbar'], [role='menu']")
          .forEach((child) => addMenuRect(child, selectionBox, range, bucket));
      }
    }

    return bucket;
  }

  function boxAt(left, top, size) {
    return {
      left,
      top,
      right: left + size.width,
      bottom: top + size.height,
      width: size.width,
      height: size.height,
    };
  }

  function fitsViewport(left, top, size) {
    return (
      left >= VIEW_MARGIN &&
      top >= VIEW_MARGIN &&
      left + size.width <= window.innerWidth - VIEW_MARGIN &&
      top + size.height <= window.innerHeight - VIEW_MARGIN
    );
  }

  function clampBox(left, top, size) {
    const maxLeft = Math.max(VIEW_MARGIN, window.innerWidth - size.width - VIEW_MARGIN);
    const maxTop = Math.max(VIEW_MARGIN, window.innerHeight - size.height - VIEW_MARGIN);
    const nextLeft = Math.min(Math.max(VIEW_MARGIN, left), maxLeft);
    const nextTop = Math.min(Math.max(VIEW_MARGIN, top), maxTop);
    return boxAt(nextLeft, nextTop, size);
  }

  function positionTip(captured, obstacles) {
    if (!tip || !captured) return;

    const coarse = window.matchMedia("(pointer: coarse)").matches;
    const extra = coarse ? 22 : 0;
    const gap = TIP_GAP + extra;
    const rect = captured.rect;
    const first = captured.first || captured.rect;
    const line = captured.line;
    const size = tipSize;
    const cx = first.left + first.width / 2 - size.width / 2;
    const midY = line.top + (line.height - size.height) / 2;
    const aboveTop = first.top - size.height - gap;
    const canSitAbove = aboveTop >= VIEW_MARGIN;

    const above = canSitAbove
      ? [
          { left: cx, top: aboveTop },
          { left: first.left, top: aboveTop },
          { left: first.right - size.width, top: aboveTop },
        ]
      : [];
    const below = [
      { left: cx, top: rect.bottom + gap },
      { left: line.right - size.width, top: line.bottom + gap },
      { left: first.left, top: rect.bottom + gap },
    ];
    // Beside overlays the rest of the line, so it is a last resort.
    const beside = [
      { left: line.right + gap, top: midY },
      { left: line.left - size.width - gap, top: midY },
    ];
    // OS selection callouts on touch devices also sit above and are not in the DOM.
    const raw = coarse ? [...below, ...above, ...beside] : [...above, ...below, ...beside];

    const candidates = raw
      .filter((pos) => fitsViewport(pos.left, pos.top, size))
      .map((pos) => boxAt(pos.left, pos.top, size));

    if (!candidates.length) {
      candidates.push(clampBox(raw[0].left, raw[0].top, size));
    }

    const pad = 6;
    const picked =
      candidates.find((box) => !obstacles.some((obstacle) => overlaps(inflate(box, pad), obstacle))) ||
      candidates[0];

    tip.style.left = `${Math.round(picked.left)}px`;
    tip.style.top = `${Math.round(picked.top)}px`;
  }

  function isSentenceAbbreviation(textBeforePunct) {
    const match = textBeforePunct.match(/(?:[A-Za-z]\.)*[A-Za-z]+$/);
    if (!match) return false;
    const word = match[0];
    if (/^(?:Mr|Mrs|Ms|Dr|Prof|Sr|Jr|vs|etc|St|Inc|Ltd|Fig|cf|al)$/i.test(word)) return true;
    return /^(?:[A-Za-z]\.)+[A-Za-z]?$/i.test(word);
  }

  function sentenceStartIndex(before) {
    let start = 0;
    const re = /[.!?…]["')\]]*\s+/g;
    let match;
    while ((match = re.exec(before))) {
      if (match[0][0] === "." && isSentenceAbbreviation(before.slice(0, match.index))) continue;
      start = match.index + match[0].length;
    }
    const newline = before.lastIndexOf("\n");
    if (newline !== -1 && newline + 1 > start) start = newline + 1;
    return start;
  }

  function sentenceEndIndex(after) {
    const re = /[.!?…]["')\]]*(?=\s|$)/g;
    let match;
    while ((match = re.exec(after))) {
      if (match[0][0] === "." && isSentenceAbbreviation(after.slice(0, match.index))) continue;
      return match.index + match[0].length;
    }
    const newline = after.indexOf("\n");
    if (newline !== -1) return newline;
    return after.length;
  }

  function collapseSpan(raw, selStart, selEnd) {
    let out = "";
    let start = 0;
    let end = 0;
    let mappedStart = false;
    let pendingSpace = false;

    for (let i = 0; i < raw.length; i++) {
      if (/\s/.test(raw[i])) {
        if (out.length) pendingSpace = true;
        continue;
      }
      if (pendingSpace) {
        out += " ";
        pendingSpace = false;
      }
      if (!mappedStart && i >= selStart) {
        start = out.length;
        mappedStart = true;
      }
      out += raw[i];
      if (i >= selStart && i < selEnd) end = out.length;
    }

    const leading = out.length - out.trimStart().length;
    if (leading) {
      out = out.slice(leading);
      start = Math.max(0, start - leading);
      end = Math.max(start, end - leading);
    }
    out = out.trimEnd();
    if (!mappedStart) start = out.length;
    if (end > out.length) end = out.length;
    if (start > end) start = end;
    return { text: out, start, end };
  }

  function meaningfulExtra(text, start, end) {
    const outside = text.slice(0, start) + text.slice(end);
    return outside.replace(/[^\p{L}\p{N}]+/gu, "").length;
  }

  function clipAround(text, start, end, cap) {
    const selStart = Math.max(0, Math.min(start, text.length));
    const selEnd = Math.max(selStart, Math.min(end, text.length));
    if (text.length <= cap) return { text, start: selStart, end: selEnd };

    const room = Math.max(0, cap - (selEnd - selStart));
    let left = Math.max(0, selStart - Math.floor(room / 2));
    let right = Math.min(text.length, selEnd + (room - (selStart - left)));
    if (left === 0) right = Math.min(text.length, cap);
    if (right === text.length) left = Math.max(0, text.length - cap);

    if (left > 0) {
      const space = text.indexOf(" ", left);
      if (space !== -1 && space < selStart) left = space + 1;
    }
    if (right < text.length) {
      const space = text.lastIndexOf(" ", right);
      if (space > selEnd) right = space;
    }

    const slice = text.slice(left, right);
    const lead = slice.length - slice.trimStart().length;
    return {
      text: slice.trim(),
      start: selStart - left - lead,
      end: selEnd - left - lead,
    };
  }

  function dropPartialWord(text, edge) {
    if (!text) return text;
    if (edge === "start") {
      const space = text.indexOf(" ");
      if (space === -1) return text;
      return text.slice(space + 1);
    }
    const space = text.lastIndexOf(" ");
    if (space <= 0) return text;
    return text.slice(0, space);
  }

  function makeVisibilityCache(root) {
    const cache = new WeakMap();
    const stop = root.parentElement;

    function isInvisible(el) {
      if (cache.has(el)) return cache.get(el);
      let hidden = false;
      if (el.hidden) {
        hidden = true;
      } else {
        const style = getComputedStyle(el);
        if (
          style.display === "none" ||
          style.visibility === "hidden" ||
          style.visibility === "collapse"
        ) {
          hidden = true;
        } else if (el.parentElement && el.parentElement !== stop) {
          hidden = isInvisible(el.parentElement);
        }
      }
      cache.set(el, hidden);
      return hidden;
    }

    return isInvisible;
  }

  function isContextBlock(el) {
    if (el.matches(CONTEXT_BLOCK_SELECTOR)) return true;
    const display = getComputedStyle(el).display;
    if (
      display === "block" ||
      display === "list-item" ||
      display === "table-cell" ||
      display === "flex" ||
      display === "grid" ||
      display === "flow-root"
    ) {
      return true;
    }
    if (display) return false;
    return /^(?:DIV|ARTICLE|SECTION|MAIN|ASIDE|HEADER|FOOTER|UL|OL|TABLE|FIGURE|DETAILS)$/.test(
      el.tagName,
    );
  }

  function findContextRoot(range) {
    const origin = range.commonAncestorContainer;
    let current = origin.nodeType === Node.ELEMENT_NODE ? origin : origin.parentElement;
    if (!current || (host && host.contains(current))) return null;

    const semantic = current.closest(CONTEXT_BLOCK_SELECTOR);
    if (
      semantic &&
      semantic !== document.body &&
      semantic !== document.documentElement &&
      !(host && host.contains(semantic))
    ) {
      return semantic;
    }

    while (
      current &&
      current !== document.body &&
      current !== document.documentElement
    ) {
      if (host && host.contains(current)) return null;
      if (isContextBlock(current)) return current;
      current = current.parentElement;
    }
    return null;
  }

  function firstText(node, acceptNode) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      return acceptNode(node) === NodeFilter.FILTER_ACCEPT ? { node, offset: 0 } : null;
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, { acceptNode });
    const found = walker.nextNode();
    return found ? { node: found, offset: 0 } : null;
  }

  function lastTextPoint(node, acceptNode) {
    if (!node) return null;
    if (node.nodeType === Node.TEXT_NODE) {
      return acceptNode(node) === NodeFilter.FILTER_ACCEPT
        ? { node, offset: node.nodeValue.length }
        : null;
    }
    const walker = document.createTreeWalker(node, NodeFilter.SHOW_TEXT, { acceptNode });
    let found = null;
    let next;
    while ((next = walker.nextNode())) found = next;
    return found ? { node: found, offset: found.nodeValue.length } : null;
  }

  function pointToText(container, offset, edge, acceptNode) {
    if (!container) return null;
    if (container.nodeType === Node.TEXT_NODE) return { node: container, offset };
    if (container.nodeType !== Node.ELEMENT_NODE) return null;

    if (edge === "start") {
      return firstText(container.childNodes[offset], acceptNode) || lastTextPoint(container, acceptNode);
    }
    if (offset <= 0) return firstText(container, acceptNode);
    return (
      lastTextPoint(container.childNodes[offset - 1], acceptNode) || firstText(container, acceptNode)
    );
  }

  function boundedText(root, point, limit, direction, acceptNode) {
    const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT, { acceptNode });
    walker.currentNode = point.node;
    const value = point.node.nodeValue || "";
    let text = direction === "before" ? value.slice(0, point.offset) : value.slice(point.offset);
    if (text.length >= limit) {
      text = direction === "before" ? text.slice(-limit) : text.slice(0, limit);
      return { text, hit: true };
    }

    const step = direction === "before" ? "previousNode" : "nextNode";
    let node;
    while ((node = walker[step]())) {
      text = direction === "before" ? node.nodeValue + text : text + node.nodeValue;
      if (text.length >= limit) {
        text = direction === "before" ? text.slice(-limit) : text.slice(0, limit);
        return { text, hit: true };
      }
    }
    return { text, hit: false };
  }

  function elementText(el, limit, direction, acceptNode) {
    const walker = document.createTreeWalker(el, NodeFilter.SHOW_TEXT, { acceptNode });
    let text = "";
    let node;
    while ((node = walker.nextNode())) {
      text += node.nodeValue;
      if (direction === "before" && text.length > limit) text = text.slice(-limit);
      if (direction === "after" && text.length >= limit) return text.slice(0, limit);
    }
    return direction === "before" && text.length > limit ? text.slice(-limit) : text;
  }

  function joinPassage(left, right) {
    if (!left) return right;
    if (!right) return left;
    const end = left.replace(/\s+$/, "");
    const start = right.replace(/^\s+/, "");
    if (!end) return start;
    if (!start) return end;
    const sep = /[.!?…]["')\]]*$/.test(end) ? " " : ". ";
    return end + sep + start;
  }

  function siblingText(root, direction, limit, acceptNode, isInvisible) {
    const skip = /^(?:NAV|HEADER|FOOTER|ASIDE|SCRIPT|STYLE|NOSCRIPT)$/;
    let text = "";
    let node = direction === "before" ? root.previousElementSibling : root.nextElementSibling;
    while (node && text.length < limit) {
      if (host && host.contains(node)) break;
      if (!skip.test(node.tagName) && !isInvisible(node)) {
        const chunk = elementText(node, limit, direction, acceptNode);
        if (chunk) text = direction === "before" ? joinPassage(chunk, text) : joinPassage(text, chunk);
      }
      node = direction === "before" ? node.previousElementSibling : node.nextElementSibling;
    }
    if (text.length > limit) {
      text = direction === "before" ? text.slice(-limit) : text.slice(0, limit);
    }
    return text;
  }

  function passageFromRange(range) {
    const root = findContextRoot(range);
    if (!root) return "";

    const isInvisible = makeVisibilityCache(root);
    const acceptNode = (node) => {
      const parent = node.parentElement;
      if (!parent) return NodeFilter.FILTER_REJECT;
      const tag = parent.tagName;
      if (tag === "SCRIPT" || tag === "STYLE" || tag === "NOSCRIPT") return NodeFilter.FILTER_REJECT;
      if (host && host.contains(parent)) return NodeFilter.FILTER_REJECT;
      if (isInvisible(parent)) return NodeFilter.FILTER_REJECT;
      return NodeFilter.FILTER_ACCEPT;
    };

    const start = pointToText(range.startContainer, range.startOffset, "start", acceptNode);
    const end = pointToText(range.endContainer, range.endOffset, "end", acceptNode);
    if (!start || !end || !root.contains(start.node) || !root.contains(end.node)) return "";

    let before = boundedText(root, start, CONTEXT_FETCH, "before", acceptNode);
    let after = boundedText(root, end, CONTEXT_FETCH, "after", acceptNode);
    if (before.hit) before = { ...before, text: dropPartialWord(before.text, "start") };
    if (after.hit) after = { ...after, text: dropPartialWord(after.text, "end") };

    const selectedRaw = range.toString();
    const selected = selectedRaw.replace(/\s+/g, " ").trim();
    if (!selected || selected.length > CONTEXT_SKIP_AT) return "";

    const sentenceBefore = before.text.slice(sentenceStartIndex(before.text));
    const sentenceAfter = after.text.slice(0, sentenceEndIndex(after.text));
    const sentence = collapseSpan(
      sentenceBefore + selectedRaw + sentenceAfter,
      sentenceBefore.length,
      sentenceBefore.length + selectedRaw.length,
    );

    const windowFrom = (beforeText, afterText) => {
      const span = collapseSpan(
        beforeText + selectedRaw + afterText,
        beforeText.length,
        beforeText.length + selectedRaw.length,
      );
      return clipAround(span.text, span.start, span.end, CONTEXT_CAP);
    };

    let chosen;
    if (meaningfulExtra(sentence.text, sentence.start, sentence.end) >= CONTEXT_MIN_EXTRA) {
      chosen = clipAround(sentence.text, sentence.start, sentence.end, CONTEXT_CAP);
    } else if (selected.length >= CONTEXT_WIDEN_BELOW) {
      return "";
    } else {
      chosen = windowFrom(before.text, after.text);
      if (meaningfulExtra(chosen.text, chosen.start, chosen.end) < CONTEXT_MIN_EXTRA) {
        const lead = siblingText(root, "before", CONTEXT_FETCH, acceptNode, isInvisible);
        const tail = siblingText(root, "after", CONTEXT_FETCH, acceptNode, isInvisible);
        let beforeText = lead ? joinPassage(lead, before.text) : before.text;
        let afterText = tail ? joinPassage(after.text, tail) : after.text;
        // The highlight sits between these strings, so an empty side still needs a seam.
        if (lead && !before.text.trim()) {
          beforeText = /[.!?…]["')\]]*$/.test(lead.trim()) ? `${lead.trim()} ` : `${lead.trim()}. `;
        }
        if (tail && !after.text.trim()) {
          afterText = /[.!?…]["')\]]*$/.test(selectedRaw.trim())
            ? ` ${tail.trim()}`
            : `. ${tail.trim()}`;
        }
        chosen = windowFrom(beforeText, afterText);
      }
    }

    if (meaningfulExtra(chosen.text, chosen.start, chosen.end) < 1) return "";
    return chosen.text;
  }

  function surroundingPassage(range) {
    try {
      return passageFromRange(range);
    } catch {
      return "";
    }
  }

  function readSelection() {
    const selection = window.getSelection();
    if (!selection || selection.isCollapsed) {
      return null;
    }

    const text = selection.toString().trim();
    if (!text || text.length < 2) {
      return null;
    }

    const range = selection.rangeCount ? selection.getRangeAt(0) : null;
    if (!range) {
      return null;
    }

    if (host && selection.anchorNode && host.contains(selection.anchorNode)) {
      return null;
    }

    const rect = boxFromRect(range.getBoundingClientRect());
    if (!rect.width && !rect.height) {
      return null;
    }

    const clientRects = [...range.getClientRects()].map(boxFromRect);
    const first = clientRects[0] || rect;
    const line = clientRects[clientRects.length - 1] || rect;
    const holes = clientRects.filter((box) => box.width && box.height);
    if (!holes.length) holes.push(rect);

    return {
      text,
      rect,
      first,
      line,
      range,
      holes,
      context: text.length > CONTEXT_SKIP_AT ? "" : surroundingPassage(range),
    };
  }

  function setMediaEnabled(value) {
    mediaEnabled = value === true;
    if (mediaEnabled) return;
    cursorTrail.length = 0;
    if (captureSession) cancelMediaCapture();
    if (lastImage && isOverlayOpen()) hideOverlay();
  }

  function cancelMediaCapture(animate = false) {
    const layer = captureLayer;
    captureSession = null;
    captureLayer = null;
    unlockScroll();
    if (!layer) return;
    if (!animate || reducedMotion.matches) {
      layer.remove();
      return;
    }

    layer.inert = true;
    layer.style.pointerEvents = "none";
    layer.animate([{ opacity: 1 }, { opacity: 0 }], {
      duration: OVERLAY_FADE_MS,
      easing: "ease-out",
      fill: "forwards",
    }).finished.then(() => layer.remove(), () => layer.remove());
  }

  function resetCursorTrail() {
    cursorTrail.length = 0;
  }

  window.addEventListener("pointerdown", resetCursorTrail, true);
  window.addEventListener("blur", resetCursorTrail);
  window.addEventListener("pagehide", resetCursorTrail);

  function completesCursorLoop(points, start, end) {
    let left = end.x;
    let right = end.x;
    let top = end.y;
    let bottom = end.y;
    for (let i = start; i < points.length - 1; i++) {
      const { x, y } = points[i];
      left = Math.min(left, x);
      right = Math.max(right, x);
      top = Math.min(top, y);
      bottom = Math.max(bottom, y);
    }

    const width = right - left;
    const height = bottom - top;
    const diameter = Math.min(width, height);
    if (diameter < 40 || Math.max(width, height) > diameter * 1.8) return false;
    const first = points[start];
    if (Math.hypot(first.x - end.x, first.y - end.y) > diameter * 0.35) return false;

    const centerX = (left + right) / 2;
    const centerY = (top + bottom) / 2;
    let turn = 0;
    let totalTurn = 0;
    for (let i = start + 1; i < points.length; i++) {
      const previousX = points[i - 1].x - centerX;
      const previousY = points[i - 1].y - centerY;
      const x = points[i].x - centerX;
      const y = points[i].y - centerY;
      const angle = Math.atan2(previousX * y - previousY * x, previousX * x + previousY * y);
      if (Math.abs(angle) > Math.PI / 2) return false;
      turn += angle;
      totalTurn += Math.abs(angle);
    }
    // A loop travels around the center in one direction with room for hand jitter.
    return Math.abs(turn) >= Math.PI * 1.75 && Math.abs(turn) >= totalTurn * 0.85;
  }

  document.addEventListener("pointermove", event => {
    if (!mediaEnabled || event.pointerType !== "mouse" || event.buttons ||
        captureSession || isOverlayOpen() || isEventFromUi(event)) {
      resetCursorTrail();
      return;
    }

    const point = { x: event.clientX, y: event.clientY, time: event.timeStamp };
    while (cursorTrail.length && (point.time - cursorTrail[0].time > 900 || cursorTrail.length >= 80)) {
      cursorTrail.shift();
    }
    const previous = cursorTrail.at(-1);
    if (previous && Math.hypot(point.x - previous.x, point.y - previous.y) < 6) return;
    cursorTrail.push(point);
    for (let start = cursorTrail.length - 8; start >= 0; start--) {
      const first = cursorTrail[start];
      if (Math.hypot(first.x - point.x, first.y - point.y) > 36) continue;
      if (!completesCursorLoop(cursorTrail, start, point)) continue;
      resetCursorTrail();
      startMediaCapture(point.x, point.y);
      return;
    }
  }, { capture: true, passive: true });

  function positionCapturePreview() {
    const { width: sourceWidth, height: sourceHeight, left: sourceLeft, top: sourceTop } = captureSourceRect;
    const maxWidth = Math.max(1, Math.min(420, window.innerWidth - VIEW_MARGIN * 2));
    const maxHeight = Math.max(1, window.innerHeight * 0.32);
    const scale = Math.min(1, maxWidth / sourceWidth, maxHeight / sourceHeight);
    const width = sourceWidth * scale;
    const height = sourceHeight * scale;
    const left = Math.max(VIEW_MARGIN, Math.min(sourceLeft, window.innerWidth - width - VIEW_MARGIN));
    const top = Math.max(VIEW_MARGIN, Math.min(sourceTop, window.innerHeight * 0.55 - height));
    lastRect = { left, top, right: left + width, bottom: top + height, width, height };
    lastHoles = [lastRect];
    Object.assign(capturePreview.style, {
      left: `${left}px`, top: `${top}px`, width: `${width}px`, height: `${height}px`,
    });
  }

  async function startMediaCapture(x, y) {
    ensureUi();
    shadow.querySelector(".cropper[inert]")?.remove();
    const session = { width: window.innerWidth, height: window.innerHeight };
    captureSession = session;
    cancelScheduledTip();
    hideTip();
    lastText = "";
    lastImage = "";
    lastRange = null;
    lastContext = "";
    lastRect = { left: x, top: y, right: x, bottom: y, width: 0, height: 0 };
    lastHoles = [];
    try {
      // Let any visible ELIX UI disappear before Chrome takes the screenshot.
      await new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      if (captureSession !== session) return;
      const response = await chrome.runtime.sendMessage({ type: "ELIX_CAPTURE" });
      if (captureSession !== session) return;
      if (response?.error || !response?.dataUrl) throw new Error(response?.error || "Could not capture this page.");
      const image = new Image();
      image.src = response.dataUrl;
      await image.decode();
      if (captureSession !== session) return;
      if (window.innerWidth !== session.width || window.innerHeight !== session.height) {
        throw new Error("The window changed size. Please capture again.");
      }
      lockScroll();
      captureLayer = document.createElement("div");
      captureLayer.setAttribute("role", "dialog");
      captureLayer.setAttribute("aria-label", "Select an image region");
      captureLayer.tabIndex = -1;
      captureLayer.className = "cropper";
      captureLayer.setAttribute("aria-describedby", "cropper-guide");
      image.draggable = false;
      image.alt = "";
      image.className = "cropper-screenshot";
      // Keep the bitmap aligned to the viewport. The layer clips the captured
      // scrollbar strip so only the page's native scrollbar is visible.
      image.style.width = `${session.width}px`;
      image.style.height = `${session.height}px`;
      const shade = document.createElement("div");
      shade.className = "cropper-wash";
      const guide = document.createElement("p");
      guide.id = "cropper-guide";
      guide.className = "cropper-guide";
      const instruction = document.createElement("span");
      instruction.textContent = "Drag to select an area.";
      const cancelHint = document.createElement("span");
      cancelHint.className = "cropper-cancel-hint";
      const escapeKey = document.createElement("kbd");
      escapeKey.className = "maxos-kbd";
      escapeKey.textContent = "esc";
      cancelHint.append(escapeKey, " to cancel");
      guide.append(tip.querySelector("svg").cloneNode(true), instruction, cancelHint);
      const box = document.createElement("div");
      box.className = "cropper-selection";
      box.hidden = true;
      captureLayer.append(image, shade, box, guide);
      shadow.append(captureLayer);
      captureLayer.addEventListener("keydown", event => {
        if (event.key === "Escape") {
          event.preventDefault();
          event.stopPropagation();
          cancelMediaCapture(true);
        }
      });
      captureLayer.focus({ preventScroll: true });
      let start = null;
      let rect = null;
      const point = event => ({
        x: Math.max(0, Math.min(captureLayer.clientWidth, event.clientX)),
        y: Math.max(0, Math.min(captureLayer.clientHeight, event.clientY)),
      });
      const update = event => {
        const end = point(event);
        const left = Math.min(start.x, end.x);
        const top = Math.min(start.y, end.y);
        rect = { left, top, right: Math.max(start.x, end.x), bottom: Math.max(start.y, end.y), width: Math.abs(end.x - start.x), height: Math.abs(end.y - start.y) };
        Object.assign(box.style, { left: `${left}px`, top: `${top}px`, width: `${rect.width}px`, height: `${rect.height}px` });
        shade.style.clipPath = `polygon(evenodd, 0 0, 100% 0, 100% 100%, 0 100%, 0 0, ${left}px ${top}px, ${rect.right}px ${top}px, ${rect.right}px ${rect.bottom}px, ${left}px ${rect.bottom}px, ${left}px ${top}px)`;
      };
      captureLayer.addEventListener("pointerdown", event => {
        if (event.button !== 0) return;
        event.preventDefault();
        event.stopPropagation();
        start = point(event);
        captureLayer.setPointerCapture(event.pointerId);
        guide.classList.add("is-drawing");
        box.hidden = false;
        update(event);
      });
      captureLayer.addEventListener("pointermove", event => {
        if (start) update(event);
      });
      captureLayer.addEventListener("pointercancel", () => cancelMediaCapture(true));
      captureLayer.addEventListener("pointerup", event => {
        if (!start || event.button !== 0) return;
        update(event);
        start = null;
        if (rect.width < 8 || rect.height < 8) {
          box.hidden = true;
          shade.style.clipPath = "";
          guide.classList.remove("is-drawing");
          return;
        }
        try {
          // Use actual bitmap dimensions: zoom and display scale need not equal devicePixelRatio.
          const scaleX = image.naturalWidth / session.width;
          const scaleY = image.naturalHeight / session.height;
          const sourceWidth = rect.width * scaleX;
          const sourceHeight = rect.height * scaleY;
          const scale = Math.min(1, 2048 / Math.max(sourceWidth, sourceHeight));
          const canvas = document.createElement("canvas");
          canvas.width = Math.max(1, Math.round(sourceWidth * scale));
          canvas.height = Math.max(1, Math.round(sourceHeight * scale));
          canvas.getContext("2d").drawImage(image, rect.left * scaleX, rect.top * scaleY, sourceWidth, sourceHeight, 0, 0, canvas.width, canvas.height);
          lastImage = canvas.toDataURL("image/png");
          captureSourceRect = rect;
          capturePreview = document.createElement("img");
          capturePreview.src = lastImage;
          capturePreview.alt = "Captured region";
          capturePreview.className = "capture-preview";
          positionCapturePreview();
          cancelMediaCapture();
          scrim.insertBefore(capturePreview, marks);
          openOverlay(true);
          if (!reducedMotion.matches && (rect.width !== lastRect.width ||
              rect.left !== lastRect.left || rect.top !== lastRect.top)) {
            capturePreview.animate([
              { transform: `translate(${rect.left - lastRect.left}px, ${rect.top - lastRect.top}px) scale(${rect.width / lastRect.width})` },
              { transform: "none" },
            ], { duration: 240, easing: "cubic-bezier(.22, 1, .36, 1)" });
          }
        } catch (error) {
          cancelMediaCapture();
          openOverlay(true);
          showError(error.message || "Could not crop this region.");
        }
      });
    } catch (error) {
      if (captureSession !== session) return;
      cancelMediaCapture();
      // Reuse the result panel for capture errors; do not send a model request.
      lastText = "";
      lastImage = "";
      ensureUi();
      focusCatcher.classList.remove("hidden");
      fadeOpen(scrim);
      updateSpotlight();
      fadeOpen(promptBar);
      lockScroll();
      positionOverlay(lastRect);
      showError(error.message || "Could not capture this page.");
    }
  }

  function storeCapture(captured) {
    lastImage = "";
    lastText = captured.text;
    lastContext = captured.context || "";
    lastRect = captured.rect;
    lastHoles = captured.holes?.length ? captured.holes : [captured.rect];
    lastRange = captured.range ? captured.range.cloneRange() : lastRange;
  }

  function revealTip(captured) {
    if (isOverlayOpen()) return;

    const live = readSelection();
    const current = live && live.text === captured.text ? live : captured;
    storeCapture(current);

    const obstacles = collectCompetingRects(current);
    positionTip(current, obstacles);
    tip.classList.remove("hidden");
  }

  function showTipForSelection() {
    if (isOverlayOpen() || captureSession) return;

    const captured = readSelection();
    if (!captured) {
      hideTip();
      return;
    }

    ensureUi();
    storeCapture(captured);
    startMenuWatch();
    revealTip(captured);

    showTimer = setTimeout(() => {
      if (!isTipOpen() || isOverlayOpen()) {
        stopMenuWatch();
        return;
      }
      revealTip(captured);
      showTimer = setTimeout(() => {
        if (!isTipOpen() || isOverlayOpen()) {
          stopMenuWatch();
          return;
        }
        revealTip(captured);
        stopMenuWatch();
      }, MENU_LATE_MS);
    }, MENU_WAIT_MS);
  }

  function scheduleTip() {
    if (isOverlayOpen() || captureSession) return;
    cancelScheduledTip();
    hideTip();
    showTimer = setTimeout(showTipForSelection, 16);
  }

  function openOverlay(imageCapture = false) {
    cancelScheduledTip();
    hideTip();

    const captured = imageCapture ? null : readSelection();
    if (captured) {
      storeCapture(captured);
    }

    if ((!lastText?.trim() && !lastImage) || !lastRect) {
      return;
    }

    ensureUi();

    clearTimeout(overlayFadeTimer);
    focusCatcher.classList.remove("hidden");
    const fromCropper = imageCapture && capturePreview;
    if (fromCropper) scrim.classList.add("from-cropper");
    fadeOpen(scrim);
    // fadeOpen commits the starting wash before the veil transitions to blur.
    if (fromCropper) scrim.classList.remove("from-cropper");
    fadeOpen(promptBar);
    clearPageSelection();
    output.classList.remove("open");
    output.classList.add("hidden");
    lockScroll();
    updateSpotlight();

    setOtherOpen(false);
    promptBar.querySelector(".other input").value = "";
    clearOutput();
    positionOverlay(lastRect);
    startDefaultExplain();
  }

  document.addEventListener(
    "mouseup",
    (event) => {
      if (event.button !== 0) return;
      if (isEventFromUi(event)) return;
      if (isOverlayOpen()) return;
      scheduleTip();
    },
    true
  );

  document.addEventListener("keyup", (event) => {
    if (event.key !== "Shift") return;
    if (isEventFromUi(event)) return;
    if (isOverlayOpen()) return;
    scheduleTip();
  });

  document.addEventListener("selectionchange", () => {
    if (isOverlayOpen() || captureSession) return;

    const selection = window.getSelection();
    const text = selection?.toString().trim() || "";
    if (!text) {
      cancelScheduledTip();
      hideTip();
      return;
    }

    if (isTipOpen() && text !== lastText) {
      hideTip();
    }
  });

  window.addEventListener(
    "scroll",
    () => {
      cursorTrail.length = 0;
      if (captureSession) {
        cancelMediaCapture();
        return;
      }
      if (isOverlayOpen()) {
        pinScroll();
        syncOverlayToSelection();
        return;
      }
      cancelScheduledTip();
      hideTip();
    },
    true
  );

  window.addEventListener("resize", () => {
    cursorTrail.length = 0;
    if (captureSession) cancelMediaCapture();
    if (isOverlayOpen() && lastRect) {
      pinScroll();
      if (capturePreview) {
        capturePreview.getAnimations().forEach(animation => animation.cancel());
        positionCapturePreview();
      }
      syncOverlayToSelection();
      updateSpotlight();
      positionOverlay(lastRect);
      return;
    }
    cancelScheduledTip();
    hideTip();
  });

  document.addEventListener("keydown", (event) => {
    if (event.key !== "Escape") return;
    cursorTrail.length = 0;

    if (captureSession) {
      event.preventDefault();
      cancelMediaCapture(true);
      return;
    }

    if (isOverlayOpen()) {
      event.preventDefault();
      if (!closeOtherOnEscape()) hideOverlay();
      return;
    }

    if (isTipOpen()) {
      event.preventDefault();
      cancelScheduledTip();
      hideTip();
    }
  });

  reducedMotion.addEventListener("change", () => {
    if (promptBar?.classList.contains("open")) animatePersonaPlaceholder();
  });
  window.addEventListener("pagehide", () => clearTimeout(placeholderTimer));
  window.addEventListener("pageshow", (event) => {
    if (event.persisted && promptBar?.classList.contains("open")) animatePersonaPlaceholder();
  });

  window.addEventListener("keydown", stopHostKeys, true);
  window.addEventListener("keypress", stopHostKeys, true);
  window.addEventListener("keyup", stopHostKeys, true);

  refreshExplainDefaults();
  chrome.storage.onChanged.addListener((changes, area) => {
    if (area !== "sync") return;
    if (changes.mediaEnabled) setMediaEnabled(changes.mediaEnabled.newValue);
    if (changes.defaultLevel) {
      explainDefaults.defaultLevel = normalizeLevel(changes.defaultLevel.newValue);
    }
    if (changes.defaultFreeform) {
      explainDefaults.defaultFreeform = String(changes.defaultFreeform.newValue || "");
      syncAgeSelector();
    }
    if (changes.apiKey || changes.dataConsent) {
      const wasReady = canExplain();
      if (changes.apiKey) hasStoredKey = Boolean(String(changes.apiKey.newValue || "").trim());
      if (changes.dataConsent) hasDataConsent = changes.dataConsent.newValue === true;
      if (!isOverlayOpen() || wasReady === canExplain()) return;
      if (canExplain()) {
        clearOutput();
        output.classList.add("hidden");
        positionOverlay(lastRect, true);
        startDefaultExplain();
      } else {
        abortExplain();
        showMissingApiKey();
      }
    }
  });
})();
