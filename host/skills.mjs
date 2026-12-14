/**
 * 把 OpenViking 里的技能接到 DSH 自己的 skill 体系上。
 *
 * DSH 的 skill 不是提示词里的一个字符串：本地 skill-filesystem 提供方扫描
 * `.dsh/skills`、`.agents/skills`、`~/dsh/skills` 等标准目录，把「名字 + 描述」
 * 交给 skill 注册表（ctx.skills）；dsh-tool-skill 再把目录渲染进会话，正文只在
 * 用户敲 `/技能名` 或模型调 skill 工具时才按需加载。
 *
 * 这里用同一个扩展点（ctx.skills.registerProvider）把 OpenViking 的两个技能根
 * 变成 DSH 的原生技能源，所以：
 *   - `/` 菜单和 `skills/list` 里能看到 OV 技能；
 *   - 点侧边栏一行等于敲 `/技能名`，宿主自己把 SKILL.md 注入这一步；
 *   - 模型按目录里的名字调 skill 工具，也是同一份正文。
 *
 * 不落盘、不装包：list() 只读 OV 的技能列表，get() 才去读那个技能的 SKILL.md。
 */
import { OvError } from "./connection.mjs";
import { splitFrontMatter } from "./frontmatter.mjs";
import { SKILL_LIST_LIMIT, listSkills, readFile } from "./viking-fs.mjs";

/** 注册表里的提供方名字。 */
export const SKILL_PROVIDER_NAME = "openviking";

/** 两个技能根：私有在前，公共在后（同名时私有优先）。 */
export const SKILL_PRIVATE_ROOT = "viking://~/skills";
export const SKILL_PUBLIC_ROOT = "viking://agent/skills";
export const SKILL_ROOTS = [SKILL_PRIVATE_ROOT, SKILL_PUBLIC_ROOT];

/**
 * 同名时的优先级：数字小的赢。
 *
 * DSH 本地：100 .dsh/skills、200 .agents/skills、300 自定义、400 ~/dsh/skills、
 * 500 ~/agents/skills、600 随包技能。OV 放在 550：标准目录里的同名技能永远优先，
 * 随包技能排在 OV 后面。本地那份才算「真的装上了」。
 */
export const OV_SKILL_RANK = 550;

/** 提供方在注册表里的来源标记（只是给模型看的来源信息，不参与优先级）。 */
export const OV_SKILL_SOURCE = "openviking";

/** DSH 的技能名语法：kebab-case。 */
const KEBAB = /^[a-z0-9]+(?:-[a-z0-9]+)*$/;

/** 名字最长这么多，免得 OV 里的怪名字撑爆目录。 */
const MAX_NAME_LENGTH = 64;

/** 一个技能只读这么多正文；再大就当异常，不往里灌。 */
const MAX_SKILL_BYTES = 1024 * 1024;

/** 默认多久重读一次 OV 的技能列表（毫秒）。 */
const DEFAULT_TTL_MS = 60_000;

/** 短哈希，给映射不出来的名字（例如中文名）一个稳定的后缀。 */
function shortHash(text) {
  let hash = 0x811c9dc5;
  for (let index = 0; index < text.length; index += 1) {
    hash ^= text.charCodeAt(index);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(6, "0").slice(-6);
}

/**
 * 把一个 OV 技能名折成 DSH 能用的 kebab-case 命令名。
 *
 * 本来就是合法名字的原样返回（绝大多数 OV 技能都是），所以 `/技能名` 和侧边栏
 * 显示的名字一致；中文、下划线、大写这些折成 slug，实在折不出来就用短哈希。
 * 这里只做一对一映射，跨技能的同名冲突由 assignCommandNames 处理。
 */
export function commandNameOf(rawName) {
  const text = String(rawName === undefined || rawName === null ? "" : rawName).trim();
  if (KEBAB.test(text) && text.length <= MAX_NAME_LENGTH) return text;
  const slug = text
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
    .slice(0, MAX_NAME_LENGTH)
    .replace(/-+$/g, "");
  if (slug !== "") return slug;
  return `ov-skill-${shortHash(text)}`;
}

/**
 * 给一批技能定命令名：同一层里重名就加 `-2`、`-3`。先到先得，所以传进来的
 * 顺序（私有根 → 公共根）就是优先级。
 */
export function assignCommandNames(skills) {
  const used = new Set();
  return skills.map(skill => {
    const base = commandNameOf(skill.name);
    let name = base;
    for (let index = 2; used.has(name); index += 1) name = `${base}-${index}`;
    used.add(name);
    return { ...skill, command: name };
  });
}

/**
 * 读两个技能根，给每条技能定好命令名。
 *
 * 一个根读失败不影响另一个（例如公共根没权限）：失败记在 roots 里，条目照常返回。
 *
 * @returns {Promise<{entries: Array, roots: Array<{root: string, rootUri: string, total: number, truncated: boolean, error: string|null}>}>}
 */
export async function buildSkillCatalog(client, { roots = SKILL_ROOTS, nodeLimit = SKILL_LIST_LIMIT } = {}) {
  const listings = [];
  for (const root of roots) {
    try {
      const listing = await listSkills(client, { root, nodeLimit });
      listings.push({
        root,
        rootUri: listing.rootUri,
        skills: listing.skills,
        total: listing.total,
        truncated: listing.truncated,
        error: null,
      });
    } catch (error) {
      listings.push({ root, rootUri: root, skills: [], total: 0, truncated: false, error: String(error?.message ?? error) });
    }
  }
  const flat = [];
  for (const listing of listings) {
    for (const skill of listing.skills) flat.push({ ...skill, name: skill.name, rawName: skill.name, root: listing.root });
  }
  return {
    entries: assignCommandNames(flat),
    roots: listings.map(({ root, rootUri, total, truncated, error }) => ({ root, rootUri, total, truncated, error })),
  };
}

/** 目录里给模型看的描述：DSH 要求非空。 */
function descriptionOf(entry) {
  const text = String(entry.description === undefined || entry.description === null ? "" : entry.description).trim();
  if (text !== "") return text;
  return `OpenViking 技能 ${entry.rawName}（没有写描述）`;
}

/** 正文里的相对资源怎么取：OV 的引用文件是 viking:// URI，不整包下载。 */
function resourceBaseOf(entry) {
  return {
    kind: "opaque",
    description: `技能包在 OpenViking 的 ${entry.uri}（SKILL.md 为 ${entry.skillMdUri}）；包里其它文件按这个 URI 下的相对路径用 OpenViking 读取，不要整包下载。`,
  };
}

/**
 * 造一个 OV 的 SkillProvider。
 *
 * list() 用 TTL 缓存，免得注册表每次发现都去敲 OV；读到的新目录和上一次不一样时
 * 通知注册表失效，这样会话目录会跟着更新。OV 连不上时返回上一次的结果（没有就空），
 * 不把「发现不完整」的警告灌进每个会话，只在本机日志里说一次。
 */
export function createOvSkillProvider({
  client,
  roots = SKILL_ROOTS,
  rank = OV_SKILL_RANK,
  ttlMs = DEFAULT_TTL_MS,
  nodeLimit = SKILL_LIST_LIMIT,
  now = () => Date.now(),
  onWarn = () => {},
  invalidate = () => {},
}) {
  let cachedAt = 0;
  let cachedEntries = null;
  let cachedSignature = "";
  let warnedAt = 0;

  const signatureOf = entries => entries.map(entry => `${entry.command}\u0000${descriptionOf(entry)}`).join("\n");

  async function load() {
    const fresh = cachedEntries !== null && now() - cachedAt < ttlMs;
    if (fresh) return cachedEntries;
    let built;
    try {
      built = await buildSkillCatalog(client, { roots, nodeLimit });
    } catch (error) {
      if (warnedAt === 0 || now() - warnedAt > 300_000) {
        warnedAt = now();
        onWarn(`读取 OpenViking 技能失败，本次不注入 OV 技能：${String(error?.message ?? error)}`);
      }
      return cachedEntries === null ? [] : cachedEntries;
    }
    const failed = built.roots.filter(item => item.error !== null);
    if (failed.length > 0 && (warnedAt === 0 || now() - warnedAt > 300_000)) {
      warnedAt = now();
      for (const item of failed) onWarn(`OpenViking 技能根读取失败（${item.root}）：${item.error}`);
    }
    // 之前读到过目录、这次某个根挂了：沿用上一次的，别把会话里的技能目录清空，
    // 也别让模型每轮都收到一份「发现不完整」的替换目录。下一个 TTL 再试。
    if (failed.length > 0 && cachedEntries !== null) {
      cachedAt = now();
      return cachedEntries;
    }
    const signature = signatureOf(built.entries);
    const changed = cachedEntries !== null && signature !== cachedSignature;
    cachedAt = now();
    cachedEntries = built.entries;
    cachedSignature = signature;
    if (changed) invalidate();
    return cachedEntries;
  }

  function candidateOf(entry) {
    return {
      name: entry.command,
      description: descriptionOf(entry),
      invocation: { modelInvocable: true, userInvocable: true },
      source: OV_SKILL_SOURCE,
      provider: SKILL_PROVIDER_NAME,
      resourceBase: resourceBaseOf(entry),
      rank,
      locator: { root: entry.root, rawName: entry.rawName, command: entry.command, uri: entry.uri, skillMdUri: entry.skillMdUri },
    };
  }

  return {
    name: SKILL_PROVIDER_NAME,

    async list(options = {}) {
      if (options !== null && options !== undefined && options.signal !== undefined && options.signal !== null && options.signal.aborted === true) {
        return [];
      }
      const entries = await load();
      return entries.map(candidateOf);
    },

    async get(candidate) {
      const locator = candidate !== null && candidate !== undefined ? candidate.locator : null;
      if (locator === null || typeof locator !== "object") return undefined;
      const skillMdUri = typeof locator.skillMdUri === "string" ? locator.skillMdUri : "";
      if (skillMdUri === "" || typeof locator.command !== "string" || locator.command === "") return undefined;
      let file;
      try {
        file = await readFile(client, skillMdUri, { maxFileBytes: MAX_SKILL_BYTES });
      } catch (error) {
        if (error?.code === "not-found") return undefined;
        throw error;
      }
      if (file.kind === "binary" || (file.kind === "too-large" && String(file.preview || "").trim() === "")) return undefined;
      const raw = file.kind === "text" ? file.content : file.preview;
      const parsed = splitFrontMatter(raw);
      return {
        name: candidate.name,
        description: candidate.description,
        invocation: candidate.invocation,
        source: OV_SKILL_SOURCE,
        provider: SKILL_PROVIDER_NAME,
        resourceBase: candidate.resourceBase,
        content: parsed.body.replace(/^\n+/, ""),
      };
    },
  };
}

/**
 * 注册 OV 技能提供方。返回 Cordis 的 disposer。
 *
 * `ctx` 必须是带 skills 服务的 scoped ctx（host 行注册就落在全局层，所有 agent 都能看到）。
 */
export function registerOvSkills(ctx, options = {}) {
  const logger = options.logger ?? null;
  const onWarn = typeof options.onWarn === "function"
    ? options.onWarn
    : message => {
      if (logger !== null && typeof logger.warn === "function") logger.warn(message);
    };
  return ctx.skills.registerProvider(control => createOvSkillProvider({
    ...options,
    onWarn,
    invalidate: () => control.invalidate(),
  }));
}

/**
 * 侧边栏用：给一个技能根出列表，命令名和提供方那边完全一致。
 *
 * 两个标准根会一起读一遍（命令名要在两个根之间去重，否则公共根里重名的那条会
 * 插进一个指向私有技能的命令），其它根只读自己。
 */
export async function catalogForRoot(client, root, { nodeLimit = SKILL_LIST_LIMIT } = {}) {
  if (typeof root !== "string" || !root.startsWith("viking://")) {
    throw new OvError("bad-request", "缺少合法的 root");
  }
  const roots = SKILL_ROOTS.includes(root) ? SKILL_ROOTS : [root];
  const catalog = await buildSkillCatalog(client, { roots, nodeLimit });
  const info = catalog.roots.find(item => item.root === root);
  if (info !== undefined && info.error !== null) {
    throw new OvError("upstream", `读取技能根失败：${info.error}`, { uri: root });
  }
  const skills = catalog.entries.filter(entry => entry.root === root);
  return {
    rootUri: info !== undefined ? info.rootUri : root,
    skills,
    total: skills.length,
    truncated: info !== undefined && info.truncated === true,
  };
}
