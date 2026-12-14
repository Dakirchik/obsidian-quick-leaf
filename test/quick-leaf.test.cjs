const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("node:fs");
const path = require("node:path");
const { JSDOM } = require("jsdom");
const tick = () => new Promise(resolve => setImmediate(resolve));

function setup(t) {
  const {window} = new JSDOM("<body></body>");
  t.after(() => window.close());
  window.HTMLElement.prototype.scrollIntoView = () => {};
  Object.defineProperty(window.HTMLElement.prototype, "innerText", {
    get() { return this.textContent; }
  });
  const result = { writes: [] };
  window.electron = { clipboard: { writeText(s) { result.copied = s; } } };
  class Component { load() {} unload() {} }
  class TFolder {
    constructor(name, parent) {
      this.name = this.path = name;
      this.children = [];
      this.parent = parent;
      parent?.children.push(this);
    }
    isRoot() { return !this.parent; }
  }
  const obsidian = {
    Component, TFolder, Plugin: class {}, PluginSettingTab: class {},
    Notice: class {}, setIcon() {},
    MarkdownRenderer: {
      async render(app, source, target, file) {
        assert.match(file, /\.md$/);
        target.innerHTML = '<strong>Текст</strong><input type="checkbox"><a href="x">Ссылка</a><button>Edit</button>';
      }
    }
  };
  // Access the panel in isolation without changing the plugin's CommonJS export.
  const source = fs.readFileSync(path.join(__dirname, "..", "main.js"), "utf8");
  const {Leaf, QuickLeaf} = new Function("require", "module", "window", "document", source + "\nreturn {Leaf, QuickLeaf:module.exports};")(
    name => { assert.equal(name, "obsidian"); return obsidian; }, {}, window, window.document
  );
  const root = new TFolder("");
  const folder = new TFolder("Работа", root);
  const files = ["Отчёт", "План"].map((basename, mtime) => ({
    basename, path: folder.path + "/" + basename + ".md", parent: folder, stat: {mtime}
  }));
  const vault = {
    getRoot: () => root, getMarkdownFiles: () => files, getFiles: () => files,
    getName: () => "Demo", getAbstractFileByPath: () => null,
    read: async () => "**Текст**",
    create: async (name, body) => { result.writes.push({name, body}); return {path:name}; }
  };
  const plugin = Object.assign(new QuickLeaf(), {app:{vault}, quickEnter:true, theme:"auto", enabled:true, saveData:async value=>{result.saved=value;}});
  const panel = plugin.active = new Leaf(plugin);
  panel.popup = window;
  panel.modalEl = panel.contentEl = window.document.body;
  panel.contentEl.addEventListener("keydown", panel.keys, true);
  panel.openFile = file => { result.opened = file; };
  panel.search();
  function type(value) {
    panel.input.value = value;
    panel.input.oninput();
  }
  function key(key, options) {
    panel.input.dispatchEvent(new window.KeyboardEvent("keydown", {
      key, bubbles:true, cancelable:true, ...options
    }));
  }
  return {panel, plugin, vault, files, key, type, result};
}

test("Manifest and package agree on the version", () => {
  assert.equal(require("../manifest.json").version, require("../package.json").version);
});

test("Search matches folder and title, including ё", t => {
  const {type, panel} = setup(t);
  type("работа отчет");
  assert.equal(panel.rows.length, 2);
  assert.match(panel.rows[0].textContent, /Отчёт/);
});

test("Preview is read-only, supports copying and opens the selected source", async t => {
  const {type, panel, key, result, files} = setup(t);
  type("Работа");
  key("ArrowDown");
  key("Enter");
  await tick();
  assert.equal(panel.page, "read");
  assert.ok(panel.input.querySelector("strong"));
  assert.ok(panel.input.querySelector("input").disabled);
  assert.equal(panel.input.querySelector("button,a[href],[contenteditable]"), null);
  assert.match(panel.footer.textContent, /Только для чтения/);
  key("Enter", {ctrlKey:true});
  assert.equal(result.writes.length, 0);
  panel.footer.querySelector(".ql-action").click();
  assert.equal(result.copied, "ТекстСсылка");
  panel.footer.querySelector(".ql-source").click();
  assert.equal(result.opened, files[0]);
  key("ArrowLeft", {altKey:true});
  assert.equal(panel.input.value, "Работа");
  assert.equal(panel.index, 1);
});

test("A late read cannot replace the restored search", async t => {
  const {type, panel, key} = setup(t);
  type("План");
  key("Enter");
  panel.back();
  await tick();
  assert.equal(panel.page, "search");
  assert.equal(panel.input.value, "План");
});

test("An empty file has nothing to copy", async t => {
  const {type, panel, vault, key} = setup(t);
  vault.read = async () => "";
  type("План");
  key("Enter");
  await tick();
  assert.ok(panel.footer.querySelector(".ql-action").disabled);
  assert.match(panel.input.textContent, /пуста/);
});

test("Create once in the selected folder and preserve the draft body", async t => {
  const {type, panel, key, result, plugin} = setup(t);
  type("Идея");
  key("Enter");
  const body = panel.list.querySelector("textarea");
  body.value = "**важно**";
  body.oninput();
  key("Enter", {ctrlKey:true});
  key("ArrowDown");
  key("Enter");
  key("Enter");
  await tick();
  assert.deepEqual(result.writes, [{name:"Работа/Идея.md", body:"**важно**"}]);
  assert.equal(plugin.draft, null);
});

test("A case-insensitive name collision never overwrites a note", async t => {
  const {type, panel, key, result} = setup(t);
  type("план");
  key("Enter", {ctrlKey:true});
  key("Enter", {ctrlKey:true});
  key("ArrowDown");
  key("Enter");
  await tick();
  assert.equal(result.writes.length, 0);
  assert.match(panel.contentEl.textContent, /уже есть/);
});

test("Nova controls clear the search without losing keyboard focus", t => {
  const {panel, type, key} = setup(t);
  type("работа");
  key("ArrowDown");
  assert.equal(panel.rows[1].getAttribute("aria-current"), "true");
  assert.match(panel.selectionStatus.textContent, /2 из 3/);
  assert.equal(panel.rows[0].hasAttribute("aria-current"), false);
  panel.contentEl.querySelector(".ql-clear").click();
  assert.equal(panel.query, "");
  assert.equal(panel.rows.length, 0);
  assert.equal(panel.input.ownerDocument.activeElement, panel.input);
});

test("Disabled Ctrl Enter has no key hint and draft errors clear on edit", t => {
  const {panel, plugin, type} = setup(t);
  plugin.quickEnter = false;
  panel.search();
  assert.doesNotMatch(panel.footer.textContent,/Ctrl/);
  panel.compose();
  assert.ok(panel.list.querySelector("textarea").hasAttribute("aria-label"));
  panel.tree();
  assert.ok(panel.contentEl.querySelector('[role="alert"]'));
  type("Название");
  panel.input.dispatchEvent(new panel.popup.Event("input"));
  assert.equal(panel.contentEl.querySelector('[role="alert"]'),null);
});

test("Theme changes preserve focus, search, draft and preferences", async t => {
  const {panel, plugin, type, result} = setup(t);
  const doc = panel.popup.document;
  const toggle = () => panel.contentEl.querySelector(".ql-theme").click();
  type("План");
  toggle();
  assert.equal(doc.body.dataset.theme, "dark");
  assert.equal(panel.input.value, "План");
  assert.equal(doc.activeElement, panel.input);
  assert.deepEqual(result.saved, {global:true,quickEnter:true,theme:"dark"});
  panel.compose();
  const area = panel.list.querySelector("textarea");
  area.value = "Черновик";
  area.oninput();
  toggle();
  assert.equal(doc.body.dataset.theme, "light");
  assert.equal(plugin.draft.body, "Черновик");
  doc.body.classList.add("theme-dark");
  await plugin.setTheme("auto");
  assert.equal(doc.body.dataset.theme, "dark");
  assert.equal(result.saved.theme, "auto");
});

test("Reader find preserves formatting and query, wraps both ways and closes first", async t => {
  const {panel,key,type,result} = setup(t);
  type("План");
  key("Enter");
  await tick();
  panel.input.firstChild.innerHTML="<p>Ёж <strong>тут</strong>. ЕЖ тут.</p><p>[a+b]</p>";
  const doc = panel.input.ownerDocument;
  key("f",{code:"KeyF",ctrlKey:true});
  const field = doc.querySelector(".ql-needle");
  assert.equal(doc.activeElement,field);
  const search = value => {field.value=value;field.oninput();};
  search("еж тут");
  assert.equal(doc.querySelector(".ql-matches").textContent,"1 / 2");
  assert.equal(doc.querySelectorAll(".ql-current").length,2);
  key("Enter",{shiftKey:true});
  assert.equal(doc.querySelector(".ql-matches").textContent,"2 / 2");
  key("Enter");
  assert.equal(doc.querySelector(".ql-matches").textContent,"1 / 2");
  search("[a+b]");
  assert.equal(doc.querySelector(".ql-current").textContent,"[a+b]");
  search("нет такого");
  assert.equal(doc.querySelector(".ql-matches").textContent,"Нет совпадений");
  search("тут");
  key("Escape");
  assert.equal(panel.page,"read");
  assert.equal(doc.activeElement,panel.input);
  assert.equal(panel.input.querySelector("mark"),null);
  assert.equal(panel.input.querySelector("strong").textContent,"тут");
  doc.querySelector(".ql-head .ql-find-button").click();
  assert.equal(doc.activeElement,field);
  key("ArrowLeft",{altKey:true});
  assert.equal(panel.input.value,"План");
  assert.equal(result.writes.length,0);
});
