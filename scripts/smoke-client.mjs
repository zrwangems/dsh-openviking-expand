#!/usr/bin/env node
/**
 * 客户端半侧的离线冒烟：把真实的 lib/client.js 放进一个最小 DSH 运行时里跑，
 * 验证信封加载、两个组件的注册、树/条目页签的渲染、@ 引用插入与 ↗ 打开。
 *
 * 为什么不用真浏览器：DSH Web 的入口要一次性 launch token，外部浏览器拿不到；
 * 这个脚本覆盖同一批逻辑（React 元素树 + 服务调用），不覆盖真实样式与布局。
 *
 * 用法：node scripts/smoke-client.mjs
 */
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import vm from "node:vm";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const source = readFileSync(join(root, "lib", "client.js"), "utf8");

/* ── 最小 React：元素树 + hooks + 重渲染 ───────────────────────────────── */
const FRAGMENT = Symbol("Fragment");
const active = { hooks: null };

function createElement(type, props, ...children) {
  return { type, props: { ...(props || {}), children: children.length > 0 ? children : undefined } };
}

const React = {
  createElement,
  Fragment: FRAGMENT,
  createContext(defaultValue) { return { _defaultValue: defaultValue, Provider: props => props.children, Consumer: () => null }; },
  useContext(value) { return value !== null && value !== undefined && value._defaultValue !== undefined ? value._defaultValue : undefined; },
  useLayoutEffect(fn, deps) { return active.hooks.useEffect(fn, deps); },
  useState(initial) { return active.hooks.useState(initial); },
  useRef(initial) { return active.hooks.useRef(initial); },
  useEffect(fn, deps) { return active.hooks.useEffect(fn, deps); },
  useCallback(fn, deps) { return active.hooks.useCallback(fn, deps); },
  useMemo(fn, deps) { return active.hooks.useCallback(fn, deps)(); },
  useSyncExternalStore(_subscribe, getSnapshot) { return getSnapshot(); },
};

function makeHooks(instance) {
  const slots = instance.slots;
  const runtime = instance.runtime;
  return {
    useState(initial) {
      const index = runtime.cursor++;
      const entry = slots[index] !== undefined ? slots[index] : (slots[index] = { value: typeof initial === "function" ? initial() : initial });
      return [entry.value, next => {
        entry.value = typeof next === "function" ? next(entry.value) : next;
        instance.dirty = true;
      }];
    },
    useRef(initial) {
      const index = runtime.cursor++;
      if (slots[index] === undefined) slots[index] = { current: initial };
      return slots[index];
    },
    /** 按依赖做记忆，否则每轮渲染都会返回新函数、把挂它的 effect 拖进死循环。 */
    useCallback(fn, deps) {
      const index = runtime.cursor++;
      const previous = slots[index];
      const same = previous !== undefined && deps !== undefined && previous.deps !== undefined
        && previous.deps.length === deps.length && previous.deps.every((value, i) => Object.is(value, deps[i]));
      if (same) return previous.value;
      slots[index] = { deps, value: fn };
      return fn;
    },
    useEffect(fn, deps) {
      const index = runtime.cursor++;
      const previous = slots[index];
      if (previous !== undefined && deps !== undefined && previous.deps !== undefined
        && previous.deps.length === deps.length && previous.deps.every((value, i) => Object.is(value, deps[i]))) {
        return;
      }
      slots[index] = { deps };
      runtime.effects.push(fn);
    },
  };
}

/**
 * 渲染一次：重置 hook 游标，挂上实例的 hooks，跑完 effects。
 * 页签描述符的 component 只是一层薄壳；它和它里面调用的普通函数组件都要展开，
 * 否则拿到的只是一堆 {type: 函数} 元素，断言不到真实的 DOM 结构。
 */
const nestedInstances = new Map();

function expandNode(node, path) {
  if (node === null || node === undefined || typeof node !== "object") return node;
  if (Array.isArray(node)) return node.map((child, index) => expandNode(child, `${path}.${index}`));
  if (node.type === FRAGMENT) return expandNode(node.props === undefined ? undefined : node.props.children, `${path}.f`);
  if (typeof node.type !== "function") {
    return { type: node.type, props: { ...node.props, children: expandNode(node.props === undefined ? undefined : node.props.children, `${path}.c`) } };
  }
  let instance = nestedInstances.get(path);
  if (instance === undefined) {
    instance = { slots: [] };
    nestedInstances.set(path, instance);
  }
  const previousHooks = active.hooks;
  instance.runtime = { cursor: 0, effects: [] };
  active.hooks = makeHooks(instance);
  const rendered = node.type(node.props);
  for (const effect of instance.runtime.effects) effect();
  active.hooks = previousHooks;
  return expandNode(rendered, path);
}

function renderOnce(instance, mount, props) {
  instance.runtime = { cursor: 0, effects: [] };
  instance.dirty = false;
  active.hooks = makeHooks(instance);
  const element = mount(props);
  const output = element !== null && element !== undefined && typeof element.type === "function"
    ? element.type(element.props)
    : element;
  for (const effect of instance.runtime.effects) effect();
  return expandNode(output, "tab");
}

async function settle(instance, mount, props) {
  // 每个顶层挂载点各有一套嵌套组件实例：换一个页签组件时不能复用上一套 hooks。
  if (instance.nestedOwner !== instance) {
    nestedInstances.clear();
    instance.nestedOwner = instance;
  }
  let output = renderOnce(instance, mount, props);
  for (let round = 0; round < 40; round += 1) {
    await new Promise(resolve => setTimeout(resolve, 10));
    // 组件内部还会展开出别的函数组件，它们的 setState 标在自己的实例上，
    // 只看顶层 instance.dirty 会让「异步取数后再渲染」这一步被跳过。
    const dirty = instance.dirty === true || [...nestedInstances.values()].some(nested => nested.dirty === true);
    if (!dirty) break;
    instance.dirty = false;
    for (const nested of nestedInstances.values()) nested.dirty = false;
    output = renderOnce(instance, mount, props);
  }
  return output;
}

/* ── 元素树工具 ────────────────────────────────────────────────────────── */
function walk(node, visit) {
  if (node === null || node === undefined || typeof node === "boolean") return;
  if (Array.isArray(node)) { node.forEach(child => walk(child, visit)); return; }
  if (typeof node !== "object") return;
  visit(node);
  if (node.props !== undefined) walk(node.props.children, visit);
}

function findAll(node, predicate) {
  const hits = [];
  walk(node, element => { if (predicate(element)) hits.push(element); });
  return hits;
}

function textOf(node) {
  if (node === null || node === undefined || typeof node === "boolean") return "";
  if (Array.isArray(node)) return node.map(textOf).join("");
  if (typeof node !== "object") return String(node);
  return node.props === undefined ? "" : textOf(node.props.children);
}

/* ── 假 DSH 运行时 ─────────────────────────────────────────────────────── */
function createRuntime() {
  const state = {
    fetchCalls: [],
    registeredTabs: [],
    registeredSlots: [],
    openedTabs: [],
    draftReferences: [],
    draftText: [],
  };

  const betterSidebar = {
    registerTab(descriptor) {
      state.registeredTabs.push(descriptor);
      return () => {};
    },
    openTab(seed) {
      state.openedTabs.push(seed);
    },
  };

  let currentDraft = "";
  const conversation = {
    input: {
      for() {
        return {
          state: { getSnapshot: () => ({ draft: currentDraft, occurrences: [], draftRev: 1, phase: "idle" }) },
          insertReference(chip, span) {
            state.draftReferences.push({ chip, span });
            return true;
          },
          setDraft(text) {
            currentDraft = text;
            state.draftText.push(text);
          },
        };
      },
    },
  };

  const ctx = {
    betterSidebar,
    get(name) {
      if (name === "betterSidebar") return betterSidebar;
      if (name === "conversation") return conversation;
      if (name === "sessions") return { scope: sessionId => ({ sessionId, emit() {} }) };
      return undefined;
    },
    on() { return () => {}; },
    provide() { return () => {}; },
    effect(factory) {
      const cleanup = factory();
      return typeof cleanup === "function" ? cleanup : () => {};
    },
    inject(names, callback) {
      const scope = {};
      for (const name of names) scope[name] = ctx.get(name);
      callback(scope);
    },
    locale: {
      dicts: {},
      register(namespace, _locale, entries) {
        this.dicts[namespace] = { ...(this.dicts[namespace] || {}), ...entries };
        return () => {};
      },
      bind(namespace) {
        return key => (this.dicts[namespace] && this.dicts[namespace][key]) || key;
      },
      getLocale() { return { id: "zh" }; },
    },
    theme: { getTheme() { return { scheme: "light", tokens: {}, revision: 0 }; } },
    slots: {
      inject(_key, callback) { callback(); return () => {}; },
      register(descriptor, component) { state.registeredSlots.push({ ...descriptor, component }); return () => {}; },
    },
  };

  const storage = new Map();
  const localStorage = {
    getItem: key => (storage.has(key) ? storage.get(key) : null),
    setItem: (key, value) => { storage.set(key, String(value)); },
    removeItem: key => { storage.delete(key); },
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    localStorage,
    location: { origin: "http://dsh.test" },
    document: {
      baseURI: "http://dsh.test/",
      getElementById() { return null; },
      createElement() { return { setAttribute() {}, appendChild() {}, style: {}, textContent: "" }; },
      head: { appendChild() {}, removeChild() {} },
      body: { appendChild() {}, removeChild() {} },
      documentElement: {},
    },
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    fetch: (url, init) => {
      state.fetchCalls.push({ url: String(url), init });
      return fakeFetch(String(url));
    },
    Array, Object, JSON, String, Number, Boolean, Math, Date,
    AbortSignal,
    URL,
    Promise,
    window: { __ModuleLoader__: { load(module) { state.module = module; } } },
  };
  sandbox.globalThis = sandbox;
  return { ctx, state, sandbox };
}

/* ── 假的宿主路由 ──────────────────────────────────────────────────────── */
function reply(result) {
  return Promise.resolve({ ok: true, status: 200, text: async () => JSON.stringify({ ok: true, result }) });
}

function fakeFetch(url) {
  if (url.includes("/openviking-expand/bootstrap")) {
    return reply({ components: { console: true, sidebar: true }, endpoint: "http://ov.test", root: "viking://", showHidden: false, nodeLimit: 1000, skillLimit: 2000 });
  }
  if (url.includes("/openviking-expand/console")) {
    // 控制台状态路由直接返回体（不套 result），与宿主实现一致。
    return Promise.resolve({
      ok: true,
      status: 200,
      json: async () => ({
        ok: true,
        serverUrl: "http://ov.test/",
        consoleUrl: "http://ov.test/",
        browserUrl: "http://ov.test/studio/home",
        health: { reachable: true, healthy: true, version: "0.5.5", authMode: "api_key" },
        studio: { reachable: true, available: true, status: 200 },
      }),
    });
  }
  if (url.includes("/openviking-expand/skills")) {
    const target = new URL(url, "http://x").searchParams.get("root");
    const isPrivate = target === "viking://~/skills";
    return reply({
      rootUri: isPrivate ? "viking://user/default/skills" : "viking://agent/skills",
      total: isPrivate ? 1 : 2,
      truncated: false,
      skills: isPrivate
        ? Array.from({ length: 205 }, (_, index) => {
          const name = `skill-${String(index).padStart(3, "0")}`;
          return { name, command: name, uri: `viking://user/default/skills/${name}`, rootUri: `viking://user/default/skills/${name}`, skillMdUri: `viking://user/default/skills/${name}/SKILL.md`, description: `私有技能 ${name}`, tags: [] };
        })
        : [
          { name: "matlab-project-wiki", command: "matlab-project-wiki", uri: "viking://agent/skills/matlab-project-wiki", rootUri: "viking://agent/skills/matlab-project-wiki", skillMdUri: "viking://agent/skills/matlab-project-wiki/SKILL.md", description: "Compile MATLAB projects", tags: [] },
          { name: "dshsa-code-wiki", command: "dshsa-code-wiki", uri: "viking://agent/skills/dshsa-code-wiki", rootUri: "viking://agent/skills/dshsa-code-wiki", skillMdUri: "viking://agent/skills/dshsa-code-wiki/SKILL.md", description: "Compile an agent harness into a wiki", tags: [] },
        ],
    });
  }
  if (url.includes("/openviking-expand/skill")) {
    const params = new URL(url, "http://x").searchParams;
    const name = params.get("name");
    return reply({
      name,
      uri: `viking://agent/skills/${name}`,
      rootUri: `viking://agent/skills/${name}`,
      skillMdUri: `viking://agent/skills/${name}/SKILL.md`,
      description: "Compile MATLAB projects",
      content: `# ${name}\n\n先读 SKILL.md。`,
      contentTruncated: false,
      files: [{ path: "SKILL.md", uri: `viking://agent/skills/${name}/SKILL.md` }, { path: "scripts/run.py", uri: `viking://agent/skills/${name}/scripts/run.py` }],
      filesTruncated: false,
    });
  }
  if (url.includes("/openviking-expand/ls")) {
    const uri = new URL(url, "http://x").searchParams.get("uri") || "viking://";
    if (uri === "viking://~/resources") {
      return reply({
        uri,
        root: uri,
        entries: [
          { uri: "viking://user/default/resources/vika", name: "vika", isDir: true, size: 0, hasL0: true, hasL1: true },
          { uri: "viking://user/default/resources/notes.md", name: "notes.md", isDir: false, size: 12, hasL0: false, hasL1: false },
        ],
        hasMore: false,
      });
    }
    if (uri === "viking://resources") {
      return reply({
        uri,
        root: uri,
        entries: [{ uri: "viking://resources/dshsa-wiki", name: "dshsa-wiki", isDir: true, size: 0, hasL0: true, hasL1: false }],
        hasMore: false,
      });
    }
    return reply({ uri, root: uri, entries: [{ uri: `${uri}/superagent`, name: "superagent", isDir: true, size: 0 }], hasMore: false });
  }
  if (url.includes("/openviking-expand/item")) {
    return reply({
      kind: "dir",
      uri: "viking://resources/EMS_paper",
      name: "EMS_paper",
      l0: {
        frontMatter: "directory: viking://resources/EMS_paper/\ngenerated_by:\n  component: SemanticProcessor\n  trigger: parent_refresh\nfreshness:\n  total_entries: 2\n  sampled_entries: 2",
        meta: { directory: "viking://resources/EMS_paper/", component: "SemanticProcessor", trigger: "parent_refresh", freshness: { totalEntries: 2, sampledEntries: 2, unsampledEntries: 0, pendingChildChanges: 0 } },
        body: "\n本目录是论文资料汇编。",
      },
      l1: {
        frontMatter: "directory: viking://resources/EMS_paper/",
        meta: { directory: "viking://resources/EMS_paper/", component: null, trigger: null, freshness: null },
        body: "\n# EMS_paper\n\n## 目录覆盖\n\n- 子项 A",
      },
      children: [{ uri: "viking://resources/EMS_paper/子项A", name: "子项A", isDir: true }],
      childrenHasMore: false,
    });
  }
  return Promise.resolve({ ok: false, status: 404, text: async () => JSON.stringify({ ok: false, error: { code: "not-found", message: "unexpected" } }) });
}

/* ── 跑起来 ────────────────────────────────────────────────────────────── */
const runtime = createRuntime();
// 回归：旧插件托管连接仍指向 127.0.0.1 时，必须更新为 bootstrap 的本机 OV 地址。
runtime.sandbox.localStorage.setItem("ov_console_connection_profiles", JSON.stringify({
  activeId: "dsh-console",
  profiles: [
    {
      id: "real",
      name: "本机 OpenViking",
      connection: {
        serviceSelection: "opensource",
        baseUrl: "http://ov.studio.test:1999/",
        apiKey: "studio-key",
        adminApiKey: "",
        accountId: "default",
        userId: "default",
      },
    },
    {
      id: "dsh-console",
      name: "OpenViking (DSH)",
      connection: { baseUrl: "http://127.0.0.1:1933", apiKey: "", accountId: "default", userId: "default" },
    },
  ],
}));
vm.runInNewContext(source, runtime.sandbox, { filename: "lib/client.js" });

const envelope = runtime.state.module;
if (envelope === undefined) throw new Error("信封没有登记模块");
if (envelope.id !== "dsh-openviking-expand") throw new Error(`信封 id 不对：${envelope.id}`);

const jsx = (type, props, key) => {
  const copy = { ...(props || {}) };
  const children = copy.children;
  delete copy.children;
  return React.createElement(type, { ...copy, key }, ...(Array.isArray(children) ? children : children === undefined ? [] : [children]));
};
const reactDom = { createPortal: node => node, flushSync: fn => fn() };
const jsxRuntime = { jsx, jsxs: jsx, Fragment: FRAGMENT };
const plugin = envelope.factory(name => {
  if (name === "react") return React;
  if (name === "react-dom") return reactDom;
  if (name === "react/jsx-runtime") return jsxRuntime;
  throw new Error(`未预期的 require：${name}`);
});
plugin.apply(runtime.ctx);
// 客户端入口先读 /bootstrap，再挂载各组件；等一轮微任务/定时器。
await new Promise(resolve => setTimeout(resolve, 50));

const report = [];
report.push(`信封 id              ${envelope.id}`);
report.push(`inject               ${JSON.stringify(plugin.inject)}`);
const seededProfiles = JSON.parse(runtime.sandbox.localStorage.getItem("ov_console_connection_profiles"));
const managedProfile = seededProfiles.profiles.find(profile => profile.id === "dsh-console");
if (seededProfiles.activeId !== "dsh-console" || managedProfile?.connection.baseUrl !== "http://ov.test") {
  throw new Error("托管 Studio 连接没有跟随本机 OV 配置更新");
}
if (!seededProfiles.profiles.some(profile => profile.id === "real")) throw new Error("覆盖了用户自己的 Studio 连接");
report.push(`托管连接             ${managedProfile.connection.baseUrl}`);

const tabIds = runtime.state.registeredTabs.map(tab => tab.id);
report.push(`注册页签             ${JSON.stringify(tabIds)}`);
if (!tabIds.includes("openviking:browse")) throw new Error("缺 browse 页签");
if (!tabIds.includes("openviking:item")) throw new Error("缺 item 页签");

const browseDescriptor = runtime.state.registeredTabs.find(tab => tab.id === "openviking:browse");
const itemDescriptor = runtime.state.registeredTabs.find(tab => tab.id === "openviking:item");
report.push(`页签标题             ${browseDescriptor.title()} / ${itemDescriptor.title()}`);
report.push(`item hidden/dedupe   ${String(itemDescriptor.hidden)} / ${String(typeof itemDescriptor.dedupeKey)}`);
report.push(`console 槽位          ${JSON.stringify(runtime.state.registeredSlots.map(slot => slot.name))}`);
const mainSlot = runtime.state.registeredSlots.find(slot => slot.name === "main" && slot.key === "openviking-console");
const consoleSidebar = runtime.state.registeredSlots.find(slot => slot.name === "sidebar.panellist" && slot.id === "openviking-console");
report.push(`console 面板槽位       ${String(mainSlot !== undefined)} / ${String(consoleSidebar !== undefined)}`);
if (mainSlot === undefined) throw new Error("缺 console main 槽位");
if (consoleSidebar === undefined) throw new Error("缺 console 侧栏入口");

// 回归：控制台 main 组件必须真的能渲染。0.3.1/0.3.2 里它引用了已经删掉的
// OVX_CONFIGURED 常量，浏览器里直接 ReferenceError、面板全白，而只检查
// 槽位是否登记是发现不了的。
const mainInstance = { slots: [] };
const consoleTree = await settle(mainInstance, props => jsx(mainSlot.component, props), {});
const consoleNodes = findAll(consoleTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ov-console") >= 0);
const consoleFrames = findAll(consoleTree, element => element.type === "iframe");
report.push(`console 渲染         ${consoleNodes.length} 个节点 / iframe ${consoleFrames.length}`);
if (consoleNodes.length === 0) throw new Error("console main 组件没有渲染出控制台界面");
const frameSrc = consoleFrames.length > 0 ? String(consoleFrames[0].props.src) : "";
if (!frameSrc.includes("/studio/home")) throw new Error(`console 没有挂同源 /studio/home iframe：${frameSrc}`);

// 回归：浏览器半侧不得再把自己的目标服务地址塞进请求（旧版会把 Studio
// localStorage 里遗留的 127.0.0.1:1933 带上去，导致连错服务）。
const serverParamCalls = runtime.state.fetchCalls.filter(call => String(call.url).indexOf("server=") >= 0);
if (serverParamCalls.length > 0) throw new Error(`浏览器半侧又把 Studio 连接带进了请求：${serverParamCalls[0].url}`);
report.push(`请求参数             ${serverParamCalls.length} 个 server=`);


/* ── 侧边栏：四个入口 / 资源文件树 / 技能行命令与引用 ──────────────────── */
const browseInstance = { slots: [] };
const browseProps = {
  ctx: runtime.ctx,
  service: runtime.ctx.betterSidebar,
  scope: { sessionId: "s1" },
  visible: true,
  tab: { id: "openviking:browse" },
};
let browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);

const switches = findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-switchbtn") >= 0);
report.push(`入口切换             ${JSON.stringify(switches.map(button => textOf(button)))}`);
if (switches.length !== 4) throw new Error(`应有 4 个入口切换，实际 ${switches.length}`);
const switchLabels = switches.map(button => textOf(button));
for (const label of ["私有资源", "公共资源", "私有技能", "公共技能"]) {
  if (!switchLabels.includes(label)) throw new Error(`缺入口：${label}`);
}
if (switches[0].props["aria-selected"] !== "true") throw new Error("默认入口不是私有资源");

const resRows = () => findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.split(" ").includes("ovx-row") && element.props.className.indexOf("ovx-skillrow") < 0);
const rowByName = name => resRows().find(row => textOf(row) === name || textOf(row).indexOf(name) === 0);
if (rowByName("vika") === undefined) throw new Error("私有资源根没有渲染出 vika 目录");
report.push(`私有资源根           ${JSON.stringify(resRows().map(row => textOf(row)))}`);

// 文件夹点击 = 展开目录，不是打开 L0/L1。
rowByName("vika").props.onClick();
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
if (rowByName("superagent") === undefined) throw new Error("点击文件夹后没有展开子目录");
const crumbText = textOf(findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-crumbbar") >= 0)[0]);
if (crumbText.indexOf("vika") < 0) throw new Error(`面包屑没有跟着展开走：${crumbText}`);
report.push(`展开 + 面包屑        ${crumbText}`);

// 文件夹右侧箭头 = 看 L0/L1。
const vikaRow = rowByName("vika");
const vikaButtons = findAll(vikaRow, element => element.type === "button" && typeof element.props?.className === "string" && element.props.className.indexOf("ovx-act") >= 0);
if (vikaButtons.length !== 2) throw new Error(`文件夹应只有 @ 和箭头两个动作，实际 ${vikaButtons.length}`);
const openedBefore = runtime.state.openedTabs.length;
vikaButtons[1].props.onClick({ stopPropagation() {} });
const arrowTab = runtime.state.openedTabs[openedBefore];
if (arrowTab === undefined || arrowTab.path !== "viking://user/default/resources/vika") throw new Error(`文件夹箭头没有打开 L0/L1：${JSON.stringify(arrowTab)}`);
report.push(`文件夹箭头           ${arrowTab.path}`);

// @ 把目录带尾斜杠插进草稿。
vikaButtons[0].props.onClick({ stopPropagation() {} });
const lastReference = runtime.state.draftReferences[runtime.state.draftReferences.length - 1];
if (lastReference === undefined || lastReference.chip.ref !== "viking://user/default/resources/vika/") throw new Error(`@ 没有插入目录引用：${JSON.stringify(lastReference)}`);
report.push(`@ 目录引用           ${lastReference.chip.ref}`);

// 文件点击直接打开，且只有一个 @ 动作、没有箭头。
const fileRow = rowByName("notes.md");
const fileButtons = findAll(fileRow, element => element.type === "button" && typeof element.props?.className === "string" && element.props.className.indexOf("ovx-act") >= 0);
if (fileButtons.length !== 1) throw new Error(`文件应只有 @ 一个动作，实际 ${fileButtons.length}`);
const openedFileAt = runtime.state.openedTabs.length;
fileRow.props.onClick();
const fileTab = runtime.state.openedTabs[openedFileAt];
if (fileTab === undefined || fileTab.path !== "viking://user/default/resources/notes.md") throw new Error(`文件点击没有打开：${JSON.stringify(fileTab)}`);
report.push(`文件点击打开         ${fileTab.path}`);

// 切到私有技能：全量拉回来，但一次只渲染 200 条，剩下的靠「显示更多」继续。
const privateSkillSwitch = findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-switchbtn") >= 0)[2];
privateSkillSwitch.props.onClick();
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
const skillRowsNow = () => findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-skillrow") >= 0);
if (skillRowsNow().length !== 200) throw new Error(`技能列表第一页应是 200 条，实际 ${skillRowsNow().length}`);
const moreButton = findAll(browseTree, element => element.type === "button" && textOf(element).indexOf("还有 5 个") >= 0)[0];
if (moreButton === undefined) throw new Error("技能超过 200 条时没有「显示更多」");
report.push(`个技能分页           ${skillRowsNow().length} + 显示更多`);
moreButton.props.onClick();
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
if (skillRowsNow().length !== 205) throw new Error(`加载更多后应是 205 条，实际 ${skillRowsNow().length}`);

// 两个资源根的面包屑与展开状态互不影响。
const publicResSwitch = findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-switchbtn") >= 0)[1];
publicResSwitch.props.onClick();
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
const publicCrumb = textOf(findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-crumbbar") >= 0)[0]);
if (publicCrumb !== "公共资源") throw new Error(`切到公共资源后面包屑不干净：${publicCrumb}`);
if (findAll(browseTree, element => element.type === "button" && textOf(element) === "私有资源").length === 0) throw new Error("切到公共资源后入口切换丢了");
report.push(`资源切换隔离         ${publicCrumb}`);

// 切到公共技能：列表来自 /skills；一行只有技能名，点击等于输入 /技能名。
  const publicSkillSwitch = findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-switchbtn") >= 0)[3];
  publicSkillSwitch.props.onClick();
  browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
  const skillRows = () => findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-skillrow") >= 0);
  const featured = skillRows().map(row => textOf(row));
  report.push(`公共技能列表         ${JSON.stringify(featured)}`);
  if (skillRows().length !== 2 || featured.join("|").indexOf("matlab-project-wiki") < 0) throw new Error("公共技能列表没有从 /skills 读出来");
  if (featured.join("|").indexOf("Compile MATLAB projects") >= 0) throw new Error("技能行还在显示介绍文字");
  if (findAll(browseTree, element => typeof element.props?.className === "string" && element.props.className.indexOf("ovx-skilldesc") >= 0).length !== 0) throw new Error("技能行还有描述节点");

const searchInput = findAll(browseTree, element => element.props?.type === "search")[0];
if (searchInput === undefined) throw new Error("技能页没有搜索框");
searchInput.props.onChange({ target: { value: "matlab" } });
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
if (skillRows().length !== 1 || textOf(skillRows()[0]).indexOf("matlab-project-wiki") < 0) throw new Error("搜索没有收窄技能列表");
searchInput.props.onChange({ target: { value: "no-such-skill" } });
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
if (skillRows().length !== 0) throw new Error("搜索不匹配时还列出了技能");
searchInput.props.onChange({ target: { value: "" } });
browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);

  const firstSkillRow = skillRows()[0];
  if (textOf(firstSkillRow) !== "matlab-project-wiki") throw new Error(`技能行应只有名字：${textOf(firstSkillRow)}`);
  const refBefore = runtime.state.draftReferences.length;
  const textBefore = runtime.state.draftText.length;
  firstSkillRow.props.onClick();
  browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
  if (runtime.state.draftReferences.length !== refBefore) throw new Error("点技能不应再插 @ 引用块");
  const inserted = runtime.state.draftText.slice(textBefore).join("");
  if (inserted.indexOf("/matlab-project-wiki") < 0) throw new Error(`点技能应插入斜杠技能，实际 ${JSON.stringify(inserted)}`);
  report.push(`技能点击 -> 斜杠    ${JSON.stringify(inserted)}`);

  // 再点一条：两个 /技能名 依次追加，都是普通文本。
  skillRows()[1].props.onClick();
  browseTree = await settle(browseInstance, props => jsx(browseDescriptor.component, props), browseProps);
  const draft = runtime.state.draftText[runtime.state.draftText.length - 1];
  if (draft !== "/matlab-project-wiki /dshsa-code-wiki ") {
    throw new Error(`两次点击应追加两个斜杠技能，实际 ${JSON.stringify(draft)}`);
  }
  report.push(`技能多选 -> 斜杠    ${JSON.stringify(draft)}`);

  // 行内只剩 ↗：打开 SKILL.md 条目页。
  const skillButtons = findAll(firstSkillRow, element => element.type === "button" && typeof element.props?.["aria-label"] === "string");
  const openButton = skillButtons.find(button => button.props["aria-label"] === "打开 SKILL.md");
  if (openButton === undefined) throw new Error("技能行缺少打开按钮");
  if (skillButtons.length !== 1) throw new Error(`技能行应只有一个按钮，实际 ${skillButtons.length} 个`);
  const tabBefore = runtime.state.openedTabs.length;
  openButton.props.onClick({ stopPropagation() {} });
  const openedItem = runtime.state.openedTabs[tabBefore];
  if (openedItem === undefined || openedItem.path !== "viking://agent/skills/matlab-project-wiki/SKILL.md") throw new Error("↗ 没有打开 SKILL.md");
  report.push(`技能行操作           ↗ ${openedItem.path}`);

const sidebarPaths = [...new Set(runtime.state.fetchCalls.map(call => new URL(call.url, "http://x").pathname))];
report.push(`侧边栏请求           ${JSON.stringify(sidebarPaths.filter(path => path.indexOf("openviking-expand") >= 0))}`);

/* 树页签在真实 DSH 浏览器里验收；离线 smoke 只覆盖信封、组件注册与页签。 */

const requestPaths = [...new Set(runtime.state.fetchCalls.map(call => new URL(call.url, "http://x").pathname))];
report.push(`请求路径             ${JSON.stringify(requestPaths)}`);
if (requestPaths.some(path => path.indexOf("/api/v1/") >= 0)) throw new Error("浏览器半侧直连了 OpenViking API");

process.stdout.write(`${report.map(line => `  ${line}`).join("\n")}\n`);
process.stdout.write("客户端冒烟通过：信封 / 双组件注册 / 页签\n");
