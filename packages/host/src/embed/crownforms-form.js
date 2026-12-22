(function () {
  "use strict";

  var RESIZE_MESSAGE = "crownforms:embed:resize";
  var SCRIPT_PATH = "/embed/crownforms-form.js";
  var script = document.currentScript;
  var scriptBase = "";

  if (script && script.src) {
    try {
      var scriptUrl = new URL(script.src, document.baseURI);
      scriptBase = scriptUrl.pathname.endsWith(SCRIPT_PATH)
        ? scriptUrl.origin + scriptUrl.pathname.slice(0, -SCRIPT_PATH.length)
        : scriptUrl.origin;
    } catch (error) {
      scriptBase = "";
    }
  }

  function clampHeight(value) {
    var height = Math.round(Number(value));
    if (!isFinite(height)) return null;
    return Math.min(12000, Math.max(80, height));
  }

  class CrownFormsFormElement extends HTMLElement {
    static get observedAttributes() {
      return ["form-id", "base-url", "src", "title", "height", "loading"];
    }

    constructor() {
      super();
      this._height = null;
      this._root = this.attachShadow({ mode: "open" });
      this._iframe = document.createElement("iframe");
      this._iframe.setAttribute("part", "iframe");
      this._iframe.setAttribute("data-crownforms-embed", "");
      this._iframe.style.display = "block";
      this._iframe.style.width = "100%";
      this._iframe.style.border = "0";
      this._iframe.style.minHeight = "480px";
      this._iframe.style.background = "#ffffff";
      this._root.appendChild(this._iframe);
      this._onMessage = this._onMessage.bind(this);
    }

    connectedCallback() {
      window.addEventListener("message", this._onMessage);
      this._render();
    }

    disconnectedCallback() {
      window.removeEventListener("message", this._onMessage);
    }

    attributeChangedCallback() {
      if (this.isConnected) this._render();
    }

    _embedUrl() {
      var src = (this.getAttribute("src") || "").trim();
      if (src) return src;
      var formId = (this.getAttribute("form-id") || "").trim();
      if (!formId) return "";
      var base = (this.getAttribute("base-url") || scriptBase || "").trim().replace(/\/+$/, "");
      return base + "/embed/forms/" + encodeURIComponent(formId);
    }

    _render() {
      var url = this._embedUrl();
      if (!url) {
        this._iframe.removeAttribute("src");
        return;
      }
      if (this._iframe.getAttribute("src") !== url) this._iframe.setAttribute("src", url);
      this._iframe.setAttribute("title", this.getAttribute("title") || "Form");
      var loading = this.getAttribute("loading");
      if (loading) this._iframe.setAttribute("loading", loading);
      else this._iframe.removeAttribute("loading");
      var height = clampHeight(this.getAttribute("height"));
      if (height !== null) this._height = height;
      this._iframe.style.minHeight = (this._height === null ? 480 : this._height) + "px";
    }

    _onMessage(event) {
      if (event.source !== this._iframe.contentWindow) return;
      var data = event.data;
      if (!data || data.type !== RESIZE_MESSAGE) return;
      var height = clampHeight(data.height);
      if (height === null) return;
      this._height = height;
      this._iframe.style.height = height + "px";
      this.dispatchEvent(new CustomEvent("crownforms-resize", { detail: { height: height } }));
    }
  }

  if (!customElements.get("crownforms-form")) {
    customElements.define("crownforms-form", CrownFormsFormElement);
  }
})();
