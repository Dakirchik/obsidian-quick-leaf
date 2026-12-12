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
  const Leaf = new Function("require", "module", "window", "document", source + "\nreturn Leaf;")(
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
  const plugin = {app:{vault}, quickEnter:true};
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
