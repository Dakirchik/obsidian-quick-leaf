const {Plugin, PluginSettingTab, requestUrl, Modal, Setting, Notice, TFolder, setIcon, Component, MarkdownRenderer} = require("obsidian");

const fold = s => s.toLowerCase().replace(/ё/g,"е");
const folderName = f => f.isRoot() ? "" : f.path;
function el(parent, tag, cls, label) {
  const item = parent.ownerDocument.createElement(tag);
  item.className = "ql-" + cls;
  if (label != null) item.textContent = label;
  parent.appendChild(item);
  return item;
}
function icon(parent, name) {
  const span = el(parent,"span","icon");
  span.setAttribute("aria-hidden","true");
  setIcon(span, name);
}
function button(parent,label,action,cls="action") {
  const b = el(parent,"button",cls,label);
  b.onclick = action;
  return b;
}
function primary(parent, label, action, shortcut) {
  const b = button(parent,label,action,"primary");
  if(shortcut) el(b,"kbd","key","Ctrl ↵");
  return b;
}
const themes = {auto:"Как в Obsidian", light:"Светлая", dark:"Тёмная"};
class Leaf {
  constructor(plugin) {
    this.app = plugin.app;
    this.plugin = plugin;
    this.vault = plugin.app.vault;
    this.query = "";
    this.expanded = new Set([""]);
    this.folder = this.vault.getRoot();

    this.keys = e => {
      if (e.isComposing || this.busy) return;
      const key = e.key;
      const mod = e.ctrlKey || e.metaKey;
      let action;
      const finding = this.page==="read" && this.find && !this.find.bar.hidden;
      if (this.page==="read" && mod && (e.code==="KeyF" || key.toLowerCase()==="f")) action = () => this.find.open();
      else if (finding && key==="Escape") action = () => this.find.close();
      else if (finding && (key==="F3" || (key==="Enter" && (e.target===this.find.field || e.target===this.input))))
        action = () => this.find.move(e.shiftKey ? -1 : 1);
      else if (key === "Escape") action = () => this.close();
      else if(this.page==="read") {
        if(e.altKey && key==="ArrowLeft") action = () => this.back();
        else if(mod && e.code==="KeyA" && e.target!==this.find.field) action = () => this.selectText();
        else if(mod && key==="Enter") action = () => {};
      }
      else if (mod && key === "Enter" && !this.plugin.quickEnter) action = () => {};
      else if (mod && key === "Enter") action = () => {
        if(this.page==="search") this.compose(true);
        else if(this.page==="edit") this.tree();
        else if(this.page==="tree") this.save();
      };
      else if (e.target === this.input && this.page !== "edit") {
        if (key==="Enter") action = () => this.page==="tree" ? this.save() : this.rows[this.index]?.click();
        if (key==="ArrowDown" || key==="ArrowUp") action = () =>
          this.select(this.index + (key==="ArrowDown"?1:-1));
        if (this.page==="tree" && !this.input.value && ["ArrowRight","ArrowLeft"].includes(key))
          action = () => this.branch(key==="ArrowRight");
      }
      if(action) {
        e.preventDefault();
        e.stopImmediatePropagation();
        action();
      }
    };
  }

  open() {
    const electron = window.electron;
    const remote = electron.remote;
    const screen = remote.screen;
    const bounds = screen.getDisplayNearestPoint(screen.getCursorScreenPoint()).workArea;
    const width = Math.min(646, bounds.width - 24);
    const x = Math.round(bounds.x + (bounds.width-width)/2);
    const y = Math.round(bounds.y + bounds.height*0.23);
    const token = electron.ipcRenderer.sendSync("popup-token");
    const popup = this.popup = window.open("about:blank","_blank",
      ["token="+token,"width="+width,"height=132","x="+x,"y="+y].join(","));
    if(!popup) throw Error("Obsidian не создал окно");
    const win = this.win = (popup.require("electron").remote || popup.require("@electron/remote")).getCurrentWindow();
    win.setAlwaysOnTop(true,"floating");
    win.setSkipTaskbar(true);
    win.setMenuBarVisibility(false);
    win.setResizable(false);
    const doc = popup.document;
    doc.title = "Quick Leaf";
    const style = el(doc.head,"style","css");
    style.textContent = this.plugin.css;
    doc.body.dataset.theme = this.plugin.effectiveTheme();
    doc.body.style.setProperty("--ql-max", Math.ceil(bounds.height*0.72)+"px");
    doc.body.className = "ql-window";
    doc.body.style.setProperty("--ql-reader-height", Math.max(70, Math.min(420, Math.floor(bounds.height*0.72)-154))+"px");
    this.modalEl = this.containerEl = el(doc.body,"div","modal");
    this.contentEl = el(this.containerEl,"div","content");
    this.containerEl.addEventListener("keydown",this.keys,true);
    const resize = () => {
      if(this.closed) return;
      const height = Math.min(Math.ceil(bounds.height*0.72),Math.ceil(this.modalEl.getBoundingClientRect().height));
      if(height>0 && height!==this.height) {
        this.height = height;
        win.setContentSize(width,height);
      }
    };
    this.search();
    resize();
    this.observer = new popup.ResizeObserver(resize);
    this.observer.observe(this.modalEl);
    popup.addEventListener("pagehide",()=>this.cleanup(),{once:true});
    popup.addEventListener("blur",()=> {
      popup.setTimeout(()=>{if(!this.closed && !doc.hasFocus() && !this.confirming) this.close();},60);
    });
    this.focus();
  }
  focus() {
    this.win.show();
    this.win.focus();
    this.popup.focus();
    this.input.focus();
    this.popup.requestAnimationFrame(()=>{
      if(!this.closed && this.page==="search") this.input.focus();
    });
  }
  cleanup() {
    this.closed = true;
    this.observer?.disconnect();
    if(this.plugin.active===this) this.plugin.active = null;
  }
  close() {
    if(this.closed) return;
    this.cleanup();
    this.popup?.close();
  }
  warn(message) {
    if(this.closed || message.startsWith("Сохранено")) return new Notice(message);
    this.contentEl.querySelector(".ql-warning")?.remove();
    const warning = el(this.contentEl,"div","warning",message);
    warning.setAttribute("role","alert");
    warning.id = "ql-warning";
    const field = this.input;
    field.setAttribute("aria-describedby",warning.id);
    field.addEventListener("input",()=>{
      warning.remove();
      field.removeAttribute("aria-describedby");
    },{once:true});
  }
  back() {
    if(this.page==="read") return this.search(this.readPath);
    if(this.page==="tree") this.compose();
    else if(this.page==="edit") this.search();
    else this.close();
  }
  themeControl(header) {
    this.themeButton = button(header,"",()=>{
      const next = this.popup.document.body.dataset.theme==="dark" ? "light" : "dark";
      this.plugin.setTheme(next);
    },"theme");
    // A pointer click must not move the caret away from the editor or search.
    this.themeButton.onmousedown = e => e.preventDefault();
    this.applyTheme();
  }
  applyTheme() {
    const body = this.popup.document.body;
    const mode = body.dataset.theme = this.plugin.effectiveTheme();
    const b = this.themeButton;
    if(!b) return;
    b.replaceChildren();
    b.title = mode==="dark" ? "Включить светлую тему" : "Включить тёмную тему";
    b.setAttribute("aria-label",b.title);
    icon(b,mode==="dark" ? "sun" : "moon");
  }
  layout(page,placeholder,value="") {
    this.find = null;
    this.page = page;
    const c = this.contentEl;
    c.replaceChildren();
    const h = el(c,"div","head");
    if(page==="search") {
      el(h,"span","nova").setAttribute("aria-hidden","true");
    } else {
      const back = button(h,"",()=>this.back(),"back");
      back.setAttribute("aria-label",page==="tree"?"К черновику":"К поиску");
      icon(back,"arrow-left");
      icon(h,page==="tree"?"folder-tree":"pen-line");
    }
    const i = this.input = el(h,"input","input");
    i.placeholder = placeholder;
    i.setAttribute("aria-label",placeholder);
    i.value = value;
    i.spellcheck = false;
    this.selectionStatus = el(c,"div","selection-status");
    this.selectionStatus.setAttribute("role","status");
    this.list = el(c,"div","list");
    this.footer = el(c,"div","footer");
    if(page!=="edit") {
      const clear = button(h,"",()=>{
        i.value = "";
        i.oninput();
        i.focus();
      },"clear");
      clear.setAttribute("aria-label","Очистить поиск");
      icon(clear,"x");
    }
    this.themeControl(h);
    i.focus();
  }
  reset() {
    this.rows = [];
    this.index = 0;
    this.list.replaceChildren();
    this.selectionStatus.textContent = "";
  }
  select(n) {
    if(!this.rows.length) return;
    this.rows[this.index]?.classList.remove("ql-selected");
    this.rows[this.index]?.removeAttribute("aria-current");
    this.index = (n+this.rows.length)%this.rows.length;
    const r = this.rows[this.index];
    r.classList.add("ql-selected");
    r.setAttribute("aria-current","true");
    this.selectionStatus.textContent = (this.index+1)+" из "+this.rows.length+" · "+r.title;
    r.scrollIntoView({block:"nearest"});
    if(r.folder) {
      this.folder = r.folder;
      this.destination.textContent = folderName(this.folder) || this.vault.getName();
    }
  }
  row(symbol,title,path,action) {
    const b = button(this.list,"",action,"row");
    icon(b,symbol);
    const info = el(b,"span","info");
    el(info,"span","title",title);
    if(path) el(info,"small","path",path);
    b.title = path ? path+" / "+title : title;
    this.rows.push(b);
    return b;
  }
  search(restorePath) {
    this.layout("search","Найти или создать заметку…",this.query);
    const files = this.vault.getMarkdownFiles().map(f=>({
      f,name:fold(f.basename),path:fold(f.path.slice(0,-3))
    }));
    const idle = el(this.footer,"small","help");
    el(idle,"kbd","key","Esc");
    el(idle,"span","label","Закрыть");
    const help = el(this.footer,"small","help");
    el(help,"kbd","key","↑ ↓");
    el(help,"span","label","Выбор");
    el(help,"kbd","key","↵");
    const verb = el(help,"span","label","Открыть");
    primary(this.footer,this.plugin.draft ? "Продолжить черновик" : "Новая заметка",()=>this.compose(true),this.plugin.quickEnter);
    const render = () => {
      this.reset();
      this.query = this.input.value;
      const q = fold(this.query.trim());
      idle.hidden = !!q;
      help.hidden = !q;
      if(!q) return;
      const words = q.split(/\s+/);
      const rank = x => x.name===q?0:x.name.startsWith(q)?1:x.name.includes(q)?2:3;
      const found = files.filter(x=>words.every(w=>x.path.includes(w)))
        .sort((a,b)=>rank(a)-rank(b)||b.f.stat.mtime-a.f.stat.mtime);
      verb.textContent = found.length ? "Читать" : this.plugin.draft ? "Продолжить" : "Создать";
      for(const {f} of found.slice(0,40))
        this.row("file-text",f.basename,folderName(f.parent),()=>this.read(f));
      this.row("plus",this.plugin.draft?"Продолжить черновик":"Создать «"+this.query.trim()+"»","",()=>this.compose(true));
      this.select(Math.max(0,found.slice(0,40).findIndex(({f})=>f.path===restorePath)));
      restorePath = null;
    };
    this.input.oninput = render;
    render();
  }
  selectText() {
    const range = this.popup.document.createRange();
    range.selectNodeContents(this.input);
    const selection = this.popup.getSelection();
    selection.removeAllRanges();
    selection.addRange(range);
  }
  readerSearch(header, text) {
    const doc = text.ownerDocument;
    const bar = el(this.contentEl,"div","find");
    text.before(bar);
    bar.hidden = true;
    bar.setAttribute("role","search");
    const field = el(bar,"input","needle");
    field.placeholder = "Найти в заметке";
    field.setAttribute("aria-label",field.placeholder);
    const count = el(bar,"span","matches","");
    count.setAttribute("role","status");
    let hits = [], position = -1;
    const control = (parent,label,glyph,action) => {
      const b = button(parent,"",action,"find-button");
      b.title = label;
      b.setAttribute("aria-label",label);
      icon(b,glyph);
      return b;
    };
    const open = () => {
      bar.hidden = false;
      trigger.setAttribute("aria-expanded","true");
      field.focus();
      field.select();
    };
    const trigger = control(header,"Найти в заметке (Ctrl + F)","search",open);
    trigger.setAttribute("aria-keyshortcuts","Control+f Meta+f");
    trigger.setAttribute("aria-expanded","false");
    header.insertBefore(trigger,this.themeButton);
    const move = delta => {
      if (!hits.length) return;
      hits[position]?.forEach(m=>m.classList.remove("ql-current"));
      position = (position + delta + hits.length) % hits.length;
      hits[position].forEach(m=>m.classList.add("ql-current"));
      count.textContent = (position+1)+" / "+hits.length;
      hits[position][0].scrollIntoView({block:"center",inline:"nearest"});
    };
    const previous = control(bar,"Предыдущее (Shift + Enter)","chevron-up",()=>move(-1));
    const next = control(bar,"Следующее (Enter)","chevron-down",()=>move(1));
    const reset = () => {
      for (const mark of hits.flat()) mark.replaceWith(...mark.childNodes);
      if (hits.length) text.normalize();
      hits = [];
      position = -1;
      previous.disabled = next.disabled = true;
      count.textContent = "";
    };
    const close = () => {
      reset();
      bar.hidden = true;
      trigger.setAttribute("aria-expanded","false");
      field.value = "";
      text.focus({preventScroll:true});
    };
    control(bar,"Закрыть поиск (Esc)","x",close);
    const search = () => {
      reset();
      if (!field.value || !text.firstElementChild) return;
      // Match across inline Markdown, but never join separate paragraphs.
      const pattern = new RegExp(field.value.replace(/[.*+?^${}()|[\]\\]/g,"\\$&").replace(/[её]/gi,"[её]"),"giu");
      const walker = doc.createTreeWalker(text,4);
      const groups = [];
      for (let n=walker.nextNode(); n; n=walker.nextNode()) {
        if (n.parentElement.closest('[hidden],[aria-hidden="true"],svg')) continue;
        const block = n.parentElement.closest("p,li,div,h1,h2,h3,h4,h5,h6,td,th,pre,blockquote");
        if (!groups.length || groups.at(-1).block !== block) groups.push({block,value:"",parts:[]});
        const group = groups.at(-1);
        group.parts.push({n,offset:group.value.length});
        group.value += n.data;
      }
      for (const {value,parts} of groups) {
        let start = 0;
        for (const match of value.matchAll(pattern)) {
          const end = match.index+match[0].length;
          const hit = [];
          hits.push(hit);
          while (parts[start].offset + parts[start].n.length <= match.index) start++;
          for (let i=start; i<parts.length && parts[i].offset<end; i++) {
            const part = parts[i];
            (part.ranges ??= []).push([Math.max(0,match.index-part.offset),Math.min(part.n.length,end-part.offset),hit]);
          }
        }
        for (const {n,ranges} of parts) {
          if (!ranges) continue;
          const fragment = doc.createDocumentFragment();
          let offset = 0;
          for (const [from,to,hit] of ranges) {
            if (from>offset) fragment.append(n.data.slice(offset,from));
            hit.push(el(fragment,"mark","match",n.data.slice(from,to)));
            offset = to;
          }
          if (offset<n.length) fragment.append(n.data.slice(offset));
          n.replaceWith(fragment);
        }
      }
      if (!hits.length) count.textContent = "Нет совпадений";
      else {
        previous.disabled = next.disabled = false;
        move(1);
      }
    };
    field.oninput = search;
    reset();
    return {bar,field,open,close,move,search};
  }

  async read(f) {
    this.page = "read";
    this.readPath = f.path;
    this.rows = [];
    const c = this.contentEl;
    c.replaceChildren();
    const header = el(c,"div","head");
    const back = button(header,"",()=>this.back(),"back");
    back.title = "К поиску (Alt + ←)";
    back.setAttribute("aria-label",back.title);
    icon(back,"arrow-left");
    const info = el(header,"div","info");
    el(info,"strong","title",f.basename).title = f.path;
    el(info,"small","path",folderName(f.parent) || this.vault.getName());
    this.themeControl(header);
    const text = this.input = el(c,"article","reader","Загрузка…");
    this.find = this.readerSearch(header,text);
    text.tabIndex = 0;
    text.classList.add("markdown-rendered");
    text.setAttribute("aria-label",f.basename+" · Только для чтения");
    const footer = this.footer = el(c,"div","footer");
    const status = el(footer,"div","readonly");
    icon(status,"book-open");
    el(status,"span","label","Только для чтения");
    const actions = el(footer,"div","actions");
    const copy = button(actions,"Скопировать всё",()=>{
      try {
        window.electron.clipboard.writeText(text.innerText);
        copy.textContent = "Скопировано";
        this.popup.setTimeout(()=>copy.textContent="Скопировать всё",1600);
      } catch {
        text.focus();
        this.selectText();
        copy.textContent = "Нажми Ctrl + C";
      }
    });
    const jump = button(actions,"Перейти в источник",()=>this.openFile(f),"source");
    icon(jump,"arrow-up-right");
    copy.disabled = true;
    text.focus();
    const component = new Component();
    try {
      const source = await this.vault.read(f);
      if(this.closed || this.input!==text) return;
      if(!source.trim()) { text.textContent = "Заметка пуста"; return; }
      const staging = document.createElement("div");
      staging.className = "markdown-rendered";
      component.load();
      await MarkdownRenderer.render(this.app,source,staging,f.path,component);
      if(this.closed || this.input!==text) return;
      // Copy the rendered DOM without Obsidian's editing handlers.
      const snapshot = text.ownerDocument.importNode(staging,true);
      snapshot.querySelectorAll("script,style,link,iframe,object,embed,button,textarea,select,.heading-collapse-indicator,.list-collapse-indicator,.frontmatter,.metadata-container").forEach(n=>n.remove());
      snapshot.querySelectorAll("input").forEach(n=>{
        if(n.type==="checkbox") n.disabled=true;
        else n.remove();
      });
      snapshot.querySelectorAll("[contenteditable]").forEach(n=>n.removeAttribute("contenteditable"));
      snapshot.querySelectorAll("a").forEach(n=>n.removeAttribute("href"));
      text.replaceChildren(snapshot);
      copy.disabled = !text.innerText.trim();
      text.scrollTop = 0;
      if (this.find.field.value) this.find.search();
    } catch(error) {
      console.error("Quick Leaf preview",error);
      if(!this.closed && this.input===text) text.textContent = "Не удалось показать заметку. Попробуй перейти в источник.";
    } finally { component.unload(); }
  }
  async openFile(f) {
    try {
      const main = window.electronWindow || window.electron.remote.getCurrentWindow();
      if(main.isMinimized()) main.restore();
      main.show();
      main.focus();
      await this.app.workspace.getLeaf(false).openFile(f);
      this.close();
    } catch { this.warn("Не удалось открыть заметку"); }
  }
  compose(fromSearch=false) {
    const d = this.plugin.draft ||= {title:this.query.trim(),body:""};
    this.layout("edit","Название заметки",d.title);
    const area = el(this.list,"textarea","editor");
    area.placeholder = "Пиши здесь… Можно использовать Markdown";
    area.setAttribute("aria-label","Текст заметки");
    area.value = d.body;
    this.input.oninput = () => d.title = this.input.value;
    area.oninput = () => d.body = area.value;
    this.input.onkeydown = e => { if(e.key==="Enter"&&!e.isComposing) area.focus(); };
    button(this.footer,"Удалить черновик",()=>{
      this.confirming = true;
      const discard = (!d.title && !d.body) || this.popup.confirm("Удалить черновик?");
      this.confirming = false;
      if(discard) {
        this.plugin.draft = null;
        this.search();
      }
    },"discard");
    primary(this.footer,"Выбрать папку",()=>this.tree(),this.plugin.quickEnter);
    if(d.title || !fromSearch) area.focus();
  }
  tree() {
    const title = this.plugin.draft.title.trim().replace(/\.md$/i,"").trim();
    if(!title || /[\\/:*?"<>|\x00-\x1f]/.test(title) || /\.$/.test(title) ||
       /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(title) || title.startsWith(".")) {
      this.warn('Укажи допустимое имя файла без символов \\ / : * ? " < > |');
      this.input.focus();
      return;
    }
    this.filename = title+".md";
    this.layout("tree","Куда сохранить? Найти папку…");
    this.destination = el(this.footer,"small","hint");
    this.submit = primary(this.footer,"Сохранить",()=>this.save(),this.plugin.quickEnter);
    this.input.oninput = () => this.drawTree();
    this.drawTree();
  }
  drawTree() {
    this.reset();
    const q = fold(this.input.value.trim());
    const visit = (f,depth) => {
      const path = folderName(f);
      const children = f.children.filter(x=>x instanceof TFolder)
        .sort((a,b)=>a.name.localeCompare(b.name,"ru",{numeric:true}));
      const expanded = this.expanded.has(path);
      if(!q || fold(path).includes(q)) {
        const n = this.rows.length;
        const r = this.row(children.length&&!q ? expanded?"chevron-down":"chevron-right":"folder",
          f.isRoot()?this.vault.getName():f.name,q?path:"",()=>{
            this.select(n);
            if(!q && children.length) this.branch(!expanded);
            else this.input.focus();
          });
        r.folder = f;
        if(children.length && !q) r.setAttribute("aria-expanded",String(expanded));
        r.style.paddingLeft = (12+(q?0:Math.min(depth,12)*17))+"px";
      }
      if(q || expanded) children.forEach(c=>visit(c,depth+1));
    };
    visit(this.vault.getRoot(),0);
    this.submit.disabled = !this.rows.length;
    if(!this.rows.length) {
      this.selectionStatus.textContent = "Папка не найдена";
      this.destination.textContent = "Папка не найдена";
      return;
    }
    this.select(Math.max(0,this.rows.findIndex(r=>r.folder===this.folder)));
    this.input.focus();
  }
  branch(open) {
    const path = folderName(this.folder);
    if(open) this.expanded.add(path);
    else if(!this.expanded.delete(path) && this.folder.parent) this.folder = this.folder.parent;
    this.drawTree();
  }
  async save() {
    if(this.page!=="tree" || this.busy || !this.rows.length) return;
    const path = [folderName(this.folder),this.filename].filter(Boolean).join("/");
    if(this.vault.getAbstractFileByPath(path) ||
       this.vault.getFiles().some(f=>f.path.toLowerCase()===path.toLowerCase())) {
      this.warn("Такая заметка уже есть. Измени название или выбери другую папку.");
      return;
    }
    this.busy = true;
    this.plugin.saving = true;
    this.contentEl.inert = true;
    this.submit.disabled = true;
    const draft = this.plugin.draft;
    try {
      const file = await this.vault.create(path,draft.body);
      if(this.plugin.draft===draft) this.plugin.draft = null;
      this.warn("Сохранено · "+path);
      if(this.plugin.active===this) await this.openFile(file);
    } catch(error) {
      this.warn("Не удалось сохранить · "+error.message);
    } finally {
      this.busy = false;
      this.plugin.saving = false;
      this.contentEl.inert = false;
      this.submit.disabled = false;
    }
  }
}

const shortcut = "Control+Alt+Space";
function compareRelease(installed, tag) {
  const match = /^v?(\d+)\.(\d+)\.(\d+)$/.exec(tag);
  if (!match) throw new Error("Invalid release");
  const parts = installed.split(".").map(Number);
  for (let i=0; i<3; i++) {
    const delta = Number(match[i+1]) - parts[i];
    if (delta) return delta;
  }
  return 0;
}

function packageSettings(plugin, container) {
  const version = plugin.manifest.version;
  const update = new Setting(container).setName("Quick Leaf " + version)
    .setDesc("Для проверки обновлений нужен интернет. Запрос отправляется на GitHub.")
    .addButton(btn => btn.setButtonText("Проверить обновления").onClick(async () => {
      btn.setDisabled(true);
      try {
        const response = await requestUrl("https://api.github.com/repos/Dakirchik/obsidian-quick-leaf/releases/latest");
        const tag = response.json.tag_name;
        update.setDesc(compareRelease(version,tag)>0 ? "Доступна версия "+tag : "Установлена актуальная версия.");
      } catch {
        update.setDesc("GitHub недоступен. Проверьте интернет или откройте релизы вручную.");
      } finally { btn.setDisabled(false); }
    }))
    .addButton(btn => btn.setButtonText("Релизы").onClick(() =>
      window.open("https://github.com/Dakirchik/obsidian-quick-leaf/releases/latest","_blank","noopener")));
  new Setting(container).setName("Удалить Quick Leaf")
    .setDesc("Только в текущем хранилище. Заметки останутся.")
    .addButton(btn => btn.setButtonText("Удалить…").setWarning().onClick(() => {
      const dialog = new Modal(plugin.app);
      dialog.titleEl.setText("Удалить Quick Leaf?");
      dialog.contentEl.createEl("p",{text:"Obsidian удалит плагин и его настройки в этом хранилище. Сохраните открытый черновик. Заметки останутся."});
      new Setting(dialog.contentEl)
        .addButton(b => b.setButtonText("Отмена").onClick(() => dialog.close()))
        .addButton(b => b.setButtonText("Удалить").setWarning().onClick(async () => {
          dialog.close();
          try {
            const manager = plugin.app.plugins;
            if (plugin.manifest.id !== "quick-leaf" || typeof manager?.uninstallPlugin !== "function") throw Error();
            await manager.uninstallPlugin("quick-leaf");
            new Notice("Quick Leaf удалён. Закройте настройки.");
          } catch {
            new Notice("Удалите Quick Leaf в настройках Obsidian → Сторонние плагины.");
          }
        }));
      dialog.open();
    }));
}

class Preferences extends PluginSettingTab {
  display() {
    const p = this.plugin;
    this.containerEl.empty();
    el(this.containerEl,"h2","settings-title","Quick Leaf");
    new Setting(this.containerEl)
      .setName("Тема панели")
      .setDesc("Кнопка солнца или луны в панели переключает светлый и тёмный режимы вручную.")
      .addDropdown(d=>d.addOptions(themes).setValue(p.theme).onChange(value=>p.setTheme(value)));
    new Setting(this.containerEl)
      .setName("Глобальная клавиша Ctrl + Alt + Space")
      .setDesc("Действует, пока открыто это хранилище. Локальную комбинацию можно убрать в разделе «Сочетания клавиш» по запросу Quick Leaf.")
      .addToggle(t=>t.setValue(p.enabled).onChange(async value=>{
        p.enabled = value;
        p.syncShortcut();
        await p.persist();
      }));
    new Setting(this.containerEl)
      .setName("Ctrl + Enter внутри панели")
      .setDesc("Перейти к созданию заметки, выбору папки или сохранению.")
      .addToggle(t=>t.setValue(p.quickEnter).onChange(async value=>{
        p.quickEnter = value;
        await p.persist();
      }));
    packageSettings(p, this.containerEl);
    const about = el(this.containerEl,"section","about");
    const logo = el(about,"img","dakir");
    logo.alt = "О DAKIR";
    this.refreshBrand = () => {
      const mode = about.dataset.theme = p.effectiveTheme();
      logo.src = "data:image/svg+xml;base64," + (mode === "light"
        ? "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMTI4IiBoZWlnaHQ9IjM4MCIgdmlld0JveD0iMCAwIDExMjggMzgwIj48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9Im4iIHgxPSIwJSIgeTE9IjMwJSIgeDI9Ijc1JSIgeTI9Ijk1JSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjODA1NUY1Ii8+PHN0b3Agb2Zmc2V0PSIwLjM4IiBzdG9wLWNvbG9yPSIjQzQ1QUY1Ii8+PHN0b3Agb2Zmc2V0PSIwLjY4IiBzdG9wLWNvbG9yPSIjRjQ5MkZGIi8+PHN0b3Agb2Zmc2V0PSIwLjg4IiBzdG9wLWNvbG9yPSIjRkY4NjYxIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRkZERjU3Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHBhdGggZmlsbD0idXJsKCNuKSIgZD0iTTI2OSA4MiBBMTUyLjQgMTUyLjQgMCAxIDAgMzE0IDEzNyBBMTQwIDEzOSAwIDEgMSAyNjkgODJaIi8+PGNpcmNsZSBjeD0iMzI2IiBjeT0iNjAiIHI9IjI4IiBmaWxsPSIjRkZCMDIwIi8+PHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBmaWxsPSIjMTIwQjFGIiBkPSJNNDM2IDEyMEg0OTBDNTY1IDEyMCA1NjUgMjI3IDQ5MCAyMjdINDM2WiBNNDUyIDEzNFYyMTJINDkwQzU0MyAyMTIgNTQzIDEzNCA0OTAgMTM0WiBNNTgzIDIyN0w2MzkgMTIwSDY1NUw3MTAgMjI3SDY5MUw2NzkgMjAySDYxM0w2MDEgMjI3WiBNNjIwIDE4OEg2NzNMNjQ2IDEzN1ogTTc1OCAxMjBINzc1VjE3M0w4MzkgMTIwSDg2MUw4MDAgMTcwTDg2MyAyMjdIODQwTDc4OSAxODBMNzc1IDE5MFYyMjdINzU4WiBNOTE0IDEyMEg5MzFWMjI3SDkxNFogTTk5NSAxMjBIMTA2NEMxMTA3IDEyMCAxMTEwIDE3OSAxMDY4IDE4NEwxMTAwIDIyN0gxMDgwTDEwNDkgMTg1SDEwMTJWMjI3SDk5NVogTTEwMTIgMTM0VjE3MUgxMDYyQzEwODggMTcxIDEwODggMTM0IDEwNjIgMTM0WiIvPjwvc3ZnPg=="
        : "PHN2ZyB4bWxucz0iaHR0cDovL3d3dy53My5vcmcvMjAwMC9zdmciIHdpZHRoPSIxMTI4IiBoZWlnaHQ9IjM4MCIgdmlld0JveD0iMCAwIDExMjggMzgwIj48ZGVmcz48bGluZWFyR3JhZGllbnQgaWQ9Im4iIHgxPSIwJSIgeTE9IjMwJSIgeDI9Ijc1JSIgeTI9Ijk1JSI+PHN0b3Agb2Zmc2V0PSIwIiBzdG9wLWNvbG9yPSIjODA1NUY1Ii8+PHN0b3Agb2Zmc2V0PSIwLjM4IiBzdG9wLWNvbG9yPSIjQzQ1QUY1Ii8+PHN0b3Agb2Zmc2V0PSIwLjY4IiBzdG9wLWNvbG9yPSIjRjQ5MkZGIi8+PHN0b3Agb2Zmc2V0PSIwLjg4IiBzdG9wLWNvbG9yPSIjRkY4NjYxIi8+PHN0b3Agb2Zmc2V0PSIxIiBzdG9wLWNvbG9yPSIjRkZERjU3Ii8+PC9saW5lYXJHcmFkaWVudD48L2RlZnM+PHBhdGggZmlsbD0idXJsKCNuKSIgZD0iTTI2OSA4MiBBMTUyLjQgMTUyLjQgMCAxIDAgMzE0IDEzNyBBMTQwIDEzOSAwIDEgMSAyNjkgODJaIi8+PGNpcmNsZSBjeD0iMzI2IiBjeT0iNjAiIHI9IjI4IiBmaWxsPSIjRkZCMDIwIi8+PHBhdGggZmlsbC1ydWxlPSJldmVub2RkIiBmaWxsPSIjRjhGNUZGIiBkPSJNNDM2IDEyMEg0OTBDNTY1IDEyMCA1NjUgMjI3IDQ5MCAyMjdINDM2WiBNNDUyIDEzNFYyMTJINDkwQzU0MyAyMTIgNTQzIDEzNCA0OTAgMTM0WiBNNTgzIDIyN0w2MzkgMTIwSDY1NUw3MTAgMjI3SDY5MUw2NzkgMjAySDYxM0w2MDEgMjI3WiBNNjIwIDE4OEg2NzNMNjQ2IDEzN1ogTTc1OCAxMjBINzc1VjE3M0w4MzkgMTIwSDg2MUw4MDAgMTcwTDg2MyAyMjdIODQwTDc4OSAxODBMNzc1IDE5MFYyMjdINzU4WiBNOTE0IDEyMEg5MzFWMjI3SDkxNFogTTk5NSAxMjBIMTA2NEMxMTA3IDEyMCAxMTEwIDE3OSAxMDY4IDE4NEwxMTAwIDIyN0gxMDgwTDEwNDkgMTg1SDEwMTJWMjI3SDk5NVogTTEwMTIgMTM0VjE3MUgxMDYyQzEwODggMTcxIDEwODggMTM0IDEwNjIgMTM0WiIvPjwvc3ZnPg==");
    };
    this.refreshBrand();
    el(about,"strong","author","Инженерия повседневности.");
    el(about,"div","creator","Алексей Фомин · @Dakirchik");
    el(about,"p","bio","Quick Leaf помогает записать мысль и сразу вернуться к работе.");
    const links = el(about,"div","profiles");
    for (const [label,url] of [["Сайт","https://dakir.tech/"],["Telegram","https://t.me/dakirtech"]]) {
      const link = el(links,"a","profile",label+" ↗");
      link.href = url;
      link.target = "_blank";
      link.rel = "noopener noreferrer";
    }
  }
}
module.exports = class QuickLeaf extends Plugin {
  async onload() {
    this.css = await this.app.vault.adapter.read(this.manifest.dir+"/styles.css");
    const prefs = await this.loadData();
    this.theme = Object.hasOwn(themes,prefs?.theme) ? prefs.theme : "auto";
    this.registerEvent(this.app.workspace.on("css-change",()=>{
      if(this.theme==="auto") {
        this.active?.applyTheme();
        this.preferencesTab?.refreshBrand?.();
      }
    }));
    this.enabled = prefs?.global === true;
    this.quickEnter = prefs?.quickEnter !== false;
    this.show = () => {
      if(this.saving) return;
      try {
        if(this.active && !this.active.popup?.closed) return this.active.focus();
        this.active = new Leaf(this);
        this.active.open();
      } catch(error) {
        this.active?.close();
        console.error("Quick Leaf",error);
        new Notice("Quick Leaf · "+error.message);
      }
    };
    this.addCommand({id:"show",name:"Найти или создать заметку",callback:this.show,
      hotkeys:[{modifiers:["Mod","Shift"],key:"K"}]});
    this.addRibbonIcon("leaf","Quick Leaf",this.show);
    this.registerObsidianProtocolHandler("quick-leaf",this.show);
    const tab = new Preferences(this.app,this);
    tab.plugin = this;
    this.preferencesTab = tab;
    this.addSettingTab(tab);
    this.syncShortcut();
  }
  effectiveTheme() {
    if(this.theme!=="auto") return this.theme;
    return document.body.classList.contains("theme-dark") ? "dark" : "light";
  }
  async setTheme(mode) {
    if(!Object.hasOwn(themes,mode)) return;
    this.theme = mode;
    this.preferencesTab?.refreshBrand?.();
    this.active?.applyTheme();
    try { await this.persist(); }
    catch { new Notice("Quick Leaf · Не удалось сохранить тему"); }
  }
  persist() { return this.saveData({global:this.enabled, quickEnter:this.quickEnter, theme:this.theme}); }
  syncShortcut() {
    if(!this.enabled && !this.owned) return;
    const keys = window.electron.remote.globalShortcut;
    if(!this.enabled && this.owned) {
      keys.unregister(shortcut);
      this.owned = false;
    } else if(this.enabled && !this.owned) {
      this.owned = keys.register(shortcut,this.show);
      if(!this.owned) new Notice("Quick Leaf · Ctrl + Alt + Space занято другой программой");
    }
  }
  onunload() {
    this.active?.close();
    if(this.owned) window.electron.remote.globalShortcut.unregister(shortcut);
    this.owned = false;
  }
};
