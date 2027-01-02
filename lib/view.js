const { CompositeDisposable, Disposable, Emitter } = require("lumine");

const Filter = require("./filter");
const { formatTimestamp } = require("./util");

const LEVELS = [
  {
    name: "verbose",
    icon: "eye",
    label: "Verbose",
    scope: "keyword.other.log.log-verbose",
  },
  { name: "info", icon: "info", label: "Info", scope: "keyword.other.log.log-info" },
  { name: "debug", icon: "bug", label: "Debug", scope: "keyword.other.log.log-debug" },
  { name: "warning", icon: "warning", label: "Warning", scope: "keyword.other.log.log-warning" },
  { name: "error", icon: "caution", label: "Error", scope: "keyword.other.log.log-error" },
];

function createElementIn(document, tagName, options = {}, children = []) {
  const element = document.createElement(tagName);
  if (options.className) {
    element.className = options.className;
  }
  if (options.tabIndex != null) {
    element.tabIndex = options.tabIndex;
  }
  if (options.text != null) {
    element.textContent = options.text;
  }
  for (const child of children) {
    element.appendChild(child);
  }
  return element;
}

function addListener(element, eventName, listener) {
  element.addEventListener(eventName, listener);
  return new Disposable(() => element.removeEventListener(eventName, listener));
}

function setElementVisible(element, visible) {
  element.style.display = visible ? "" : "none";
}

class FilterView {
  constructor(
    textEditor,
    store,
    window = lumine.workspace.getWindowForElement(textEditor.getElement()) ??
      lumine.workspace.getMainWindow(),
  ) {
    this.document = window.getDocument();
    this.textEditor = textEditor;
    this.store = store;
    this.disposables = new CompositeDisposable();
    this.emitter = new Emitter();
    this.filter = new Filter(textEditor);

    const state = store.get(textEditor) || {};
    this.tailEnabled = state.tailEnabled || false;
    this.caseInsensitive = state.caseInsensitive != null ? state.caseInsensitive : true;
    this.regexEnabled = state.regexEnabled || false;
    this.hiddenLevels = { ...state.hiddenLevels };
    this.filter.setCaseInsensitive(this.caseInsensitive);
    this.filter.setRegexEnabled(this.regexEnabled);

    this.buildElement();
    setElementVisible(this.timestamps, false);
    if (state.filterText) {
      this.filterBuffer.setText(state.filterText);
    }

    this.handleEvents();
    this.updateButtons();
    this.updateLevelVisibility();
    this.updateDescription();
    this.addTooltips();
    this.restoreFilters();
  }

  onDidRequestClose(callback) {
    return this.emitter.on("did-request-close", callback);
  }

  getElement() {
    return this.element;
  }

  destroy() {
    this.disposables.dispose();
    this.filter.destroy();
    this.emitter.dispose();
    if (!this.filterEditor.isDestroyed()) {
      this.filterEditor.destroy();
    }
    this.element.remove();
  }

  saveState() {
    const filterText = this.readQuery();
    if (filterText === null) return Promise.resolve();
    return this.store.set(this.textEditor, {
      filterText,
      tailEnabled: this.tailEnabled,
      caseInsensitive: this.caseInsensitive,
      regexEnabled: this.regexEnabled,
      hiddenLevels: { ...this.hiddenLevels },
    });
  }

  restoreState(state = {}) {
    this.tailEnabled = state.tailEnabled || false;
    this.caseInsensitive = state.caseInsensitive ?? true;
    this.regexEnabled = state.regexEnabled || false;
    this.hiddenLevels = { ...state.hiddenLevels };
    this.filter.setCaseInsensitive(this.caseInsensitive);
    this.filter.setRegexEnabled(this.regexEnabled);
    this.filterBuffer.setText(state.filterText || "");
    this.filter.filterLevels(this.getHiddenScopes());
    this.confirm();
    this.updateButtons();
  }

  restoreFilters() {
    const scopes = this.getHiddenScopes();
    if (scopes.length) {
      this.filter.filterLevels(scopes);
    }
    if (this.filterBuffer.getLength()) {
      this.confirm();
    }
  }

  buildElement() {
    const createElement = (...args) => createElementIn(this.document, ...args);
    const createIcon = (name) => lumine.icons.create(name, { set: "svg", document: this.document });
    const createAction = (className, label, icon) => {
      const button = createElement("button", { className: `${className} native-key-bindings` }, [
        createIcon(icon),
      ]);
      button.type = "button";
      button.setAttribute("aria-label", label);
      return button;
    };
    this.filterEditor = lumine.workspace.buildTextEditor({
      mini: true,
      tabLength: 2,
      softTabs: true,
      softWrapped: false,
      placeholderText: "Filter in current buffer",
    });
    this.filterBuffer = this.filterEditor.getBuffer();
    this.filterEditorElement = lumine.views.getView(this.filterEditor);

    this.timestampStart = createElement("code");
    this.timestampEnd = createElement("code");
    this.timestamps = createElement("section", {}, [
      createElement("div", { className: "input-block log-timestamps" }, [
        this.timestampStart,
        createElement("div", { className: "input-block-item input-block-item--flex" }, [
          createIcon("previous"),
          createElement("div", { className: "log-timestamps-line" }),
          createIcon("next"),
        ]),
        this.timestampEnd,
      ]),
    ]);

    this.closeButton = createAction(
      "header-item close-button pull-right",
      "Close log filter",
      "clear",
    );
    this.descriptionLabel = createElement("span", { className: "header-item description" });
    this.descriptionWarningLabel = createElement("span", {
      className: "header-item description warning",
    });

    this.filterButton = createElement("button", { className: "btn btn-next", text: "Filter" });
    this.tailButton = createAction("btn", "Tail on file changes", "arrow-down");
    this.regexButton = createAction("btn", "Use Regex", "regex");
    this.caseSensitiveButton = createAction("btn", "Match Case", "match-case");

    this.levelButtons = new Map();
    for (const level of LEVELS) {
      this.levelButtons.set(
        level.name,
        createAction(`btn log-level-${level.name}`, `Hide ${level.label} entries`, level.icon),
      );
    }

    this.levelButtonGroup = createElement(
      "span",
      { className: "btn-group btn-toggle btn-group-levels" },
      [...this.levelButtons.values()],
    );
    this.optionsLabel = createElement(
      "span",
      { className: "header-item options-label pull-right" },
      [
        createElement("span", { text: "Options: " }),
        createElement("span", { className: "btn-group btn-toggle btn-group-options" }, [
          this.tailButton,
          this.regexButton,
          this.caseSensitiveButton,
        ]),
        this.levelButtonGroup,
      ],
    );

    this.element = createElement("div", { className: "log-filter-view", tabIndex: -1 }, [
      this.timestamps,
      createElement("header", { className: "header" }, [
        createElement("span", { className: "header-item title", text: "Log Filter" }),
        this.closeButton,
        this.optionsLabel,
        this.descriptionLabel,
        this.descriptionWarningLabel,
      ]),
      createElement("section", { className: "input-block filter-container" }, [
        createElement(
          "div",
          { className: "input-block-item input-block-item--flex editor-container" },
          [this.filterEditorElement],
        ),
        createElement("div", { className: "input-block-item" }, [this.filterButton]),
      ]),
    ]);
  }

  addTooltips() {
    this.disposables.add(
      lumine.tooltips.add(this.filterButton, { title: "Filter Log Lines" }),
      lumine.tooltips.add(this.tailButton, { title: "Tail On File Changes" }),
      lumine.tooltips.add(this.regexButton, { title: "Use Regex" }),
      lumine.tooltips.add(this.caseSensitiveButton, { title: "Toggle case sensitivity" }),
      lumine.tooltips.add(this.closeButton, {
        title: 'Close Panel <span class="keystroke">Esc</span>',
        html: true,
      }),
    );

    for (const level of LEVELS) {
      this.disposables.add(
        lumine.tooltips.add(this.levelButtons.get(level.name), {
          title: `Hide ${level.label} Level`,
        }),
      );
    }
  }

  handleEvents() {
    this.disposables.add(
      lumine.commands.add(this.filterEditorElement, {
        "core:confirm": () => this.confirm(),
      }),
      lumine.commands.add(this.element, {
        "core:cancel": (event) => {
          event.stopPropagation();
          this.emitter.emit("did-request-close");
        },
      }),
      this.filter.onDidChangeState((state) => this.updateDescription(state)),
      addListener(this.filterButton, "click", () => this.confirm()),
      addListener(this.tailButton, "click", () => this.toggleTail()),
      addListener(this.regexButton, "click", () => this.toggleRegex()),
      addListener(this.caseSensitiveButton, "click", () => this.toggleCaseSensitivity()),
      addListener(this.closeButton, "click", () => this.emitter.emit("did-request-close")),
      addListener(this.element, "focus", () => this.filterEditorElement.focus()),
      this.filterEditor.onDidStopChanging(() => {
        this.saveState();
        // Clearing the input restores every line without waiting for a confirm.
        if (this.filterBuffer.getLength() === 0) this.filter.filterText("");
      }),
      this.textEditor.onDidStopChanging(() => this.updateTimestamps()),
      this.textEditor.observeGrammar(() => {
        if (this.textEditor.getGrammar() === lumine.grammars.nullGrammar)
          this.emitter.emit("did-request-close");
        else this.updateLevelVisibility();
      }),
      this.textEditor.onDidDestroy(() => this.emitter.emit("did-request-close")),
      this.textEditor.getBuffer().onDidReload(() => this.tail()),
      lumine.config.onDidChange("log-filter.adjacentLines", () => this.refreshTextFilter()),
      lumine.config.onDidChange("log-filter.foldPosition", () => this.filter.refold()),
      lumine.config.onDidChange("log-filter.grammarScopes", () => this.updateLevelVisibility()),
    );

    for (const level of LEVELS) {
      this.disposables.add(
        addListener(this.levelButtons.get(level.name), "click", () => this.toggleLevel(level.name)),
      );
    }

    this.updateTimestamps();
    this.disposables.add(this.textEditor.onDidTokenize(() => this.updateTimestamps()));
  }

  toggleTail() {
    this.tailEnabled = !this.tailEnabled;
    this.updateButtons();
    this.saveState();
  }

  toggleRegex() {
    this.regexEnabled = !this.regexEnabled;
    this.filter.setRegexEnabled(this.regexEnabled);
    this.updateButtons();
    this.saveState();
    return this.refreshTextFilter();
  }

  toggleCaseSensitivity() {
    this.caseInsensitive = !this.caseInsensitive;
    this.filter.setCaseInsensitive(this.caseInsensitive);
    this.updateButtons();
    this.saveState();
    return this.refreshTextFilter();
  }

  toggleLevel(name) {
    this.hiddenLevels[name] = !this.hiddenLevels[name];
    this.updateButtons();
    this.saveState();
    return this.filter.filterLevels(this.getHiddenScopes());
  }

  updateButtons() {
    const update = (button, pressed) => {
      button.classList.toggle("selected", Boolean(pressed));
      button.setAttribute("aria-pressed", String(Boolean(pressed)));
    };
    update(this.tailButton, this.tailEnabled);
    update(this.regexButton, this.regexEnabled);
    update(this.caseSensitiveButton, !this.caseInsensitive);
    for (const level of LEVELS) {
      update(this.levelButtons.get(level.name), Boolean(this.hiddenLevels[level.name]));
    }
  }

  // Severity comes from the log grammar's scopes, so the buttons are pointless
  // — and misleading — on a buffer using any other grammar.
  updateLevelVisibility() {
    const scopes = lumine.config.get("log-filter.grammarScopes") ?? [];
    const isLog = scopes.includes(this.textEditor.getGrammar()?.scopeName);
    setElementVisible(this.levelButtonGroup, isLog);
  }

  confirm() {
    const query = this.readQuery();
    return this.filter.filterText(query ?? "");
  }

  readQuery() {
    if (this.filterBuffer.getLength() > 65536) {
      if (!this.queryRejected) {
        this.queryRejected = true;
        lumine.notifications.addWarning("Log Filter", {
          detail:
            "Filter queries are limited to 65536 UTF-16 units. The oversized query was not read or saved.",
          persistent: true,
        });
        this.filter.filterText("");
      }
      return null;
    }
    this.queryRejected = false;
    return this.filterBuffer.getText();
  }

  refreshTextFilter() {
    if (this.filterBuffer.getLength() > 0) {
      return this.confirm();
    }
  }

  getHiddenScopes() {
    return LEVELS.filter((level) => this.hiddenLevels[level.name]).map((level) => level.scope);
  }

  focusTextEditor() {
    if (this.textEditor.isDestroyed()) return;
    const element = this.textEditor.getElement();
    if (element.ownerDocument === this.document && element.isConnected) element.focus();
  }

  toggleFocus() {
    if (this.filterEditorElement.contains(this.document.activeElement)) {
      return this.focusTextEditor();
    }
    return this.filterEditorElement.focus();
  }

  updateDescription({ lines, hidden, working, status } = this.filter.state) {
    this.descriptionLabel.textContent = hidden
      ? `Showing ${lines - hidden} of ${lines} log lines`
      : `Showing ${lines} log lines`;

    this.descriptionWarningLabel.textContent = working ? "Filtering…" : (status ?? "");
  }

  setVisible(visible) {
    this.suspended = !visible;
    if (visible && this.timestampsDirty) this.updateTimestamps();
  }

  updateTimestamps() {
    this.timestampsDirty = this.suspended;
    if (this.suspended) return;
    const update = (result) => {
      if (!result || this.filter.destroyed) return;
      if (this.suspended) {
        this.timestampsDirty = true;
        return;
      }
      const { start: timestampStart, end: timestampEnd } = result;

      if (!(timestampStart && timestampEnd)) {
        setElementVisible(this.timestamps, false);
        return;
      }

      this.timestampStart.textContent = formatTimestamp(timestampStart);
      this.timestampEnd.textContent = formatTimestamp(timestampEnd);
      setElementVisible(this.timestamps, true);
    };
    const result = this.filter.getTimestamps();
    if (result?.then)
      return result.then(update).catch((error) => {
        if (!this.filter.destroyed) console.error("Unable to read log timestamps", error);
      });
    return update(result);
  }

  tail() {
    if (!this.tailEnabled || this.textEditor.isDestroyed()) {
      return;
    }
    // Scroll the viewport to the bottom without moving the cursor, so a user
    // editing elsewhere in the buffer is not yanked to the end.
    return this.textEditor.scrollToBufferPosition([this.textEditor.getLastBufferRow(), 0], {
      mode: "nearest",
    });
  }
}

module.exports = FilterView;
