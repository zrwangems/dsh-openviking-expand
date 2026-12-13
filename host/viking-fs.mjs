/**
 * viking:// 只读访问层：把 OpenViking 的 fs/content 接口整理成浏览器半侧要的形状。
 *
 * 三件事：
 *  - URI 校验（只接受 viking://，拒绝 `..` 与控制字符，绝不碰宿主机文件系统）；
 *  - 目录列表（ls）与文件正文（read）；
 *  - 目录的 L0+L1 组合数据（.abstract.md / .overview.md 的 front matter + 正文）。
 */
import { OvError } from "./connection.mjs";
import { describeMeta, splitFrontMatter } from "./frontmatter.mjs";

/** L0 摘要文件（隐藏项，默认不在树里出现）。 */
export const L0_FILE = ".abstract.md";

/** L1 概览文件。 */
export const L1_FILE = ".overview.md";

/** 目录视图里最多带回的子项数量。 */
const CHILDREN_LIMIT = 200;

/** 技能包内最多带回的文件路径数量（只用于给模型指路，不做文件浏览）。 */
const SKILL_FILES_LIMIT = 500;

/** 技能页默认拉取条数：200 只是浏览器端单页大小，不是技能总数上限。 */
export const SKILL_LIST_LIMIT = 2000;

/** 超大文件的预览行数。 */
const PREVIEW_LINES = 200;

/** URI 合法性：协议、路径段、控制字符、查询串全部检查。 */
export function assertVikingUri(uri) {
  if (typeof uri !== "string" || uri.trim() === "") {
    throw new OvError("bad-uri", "缺少 viking:// URI");
  }
  const text = uri.trim();
  if (!text.startsWith("viking://")) {
    throw new OvError("bad-uri", `只接受 viking:// URI：${text}`);
  }
  if (/[\u0000-\u001f\u007f]/.test(text)) {
    throw new OvError("bad-uri", "URI 含控制字符");
  }
  if (/[?#\\]/.test(text)) {
    throw new OvError("bad-uri", "URI 不能带查询串、片段或反斜杠");
  }
  const path = text.slice("viking://".length);
  if (path.split("/").some(segment => segment === ".." || segment === ".")) {
    throw new OvError("bad-uri", "URI 不能包含 . 或 .. 路径段");
  }
  return text;
}

/** 取 URI 末段作为显示名；根返回 `viking://`。 */
export function uriName(uri) {
  const text = String(uri || "").replace(/\/+$/, "");
  if (text === "viking://" || text === "viking:") return "viking://";
  const index = text.lastIndexOf("/");
  return index === -1 ? text : text.slice(index + 1);
}

/** 拼接子项 URI（父 URI 的无尾斜杠形式 + 名字）。 */
export function childUri(parent, name) {
  const raw = String(parent || "");
  const leaf = String(name || "").replace(/^\/+/, "");
  if (raw === "viking://" || raw === "viking:") return `viking://${leaf}`;
  const base = raw.replace(/\/+$/, "");
  return `${base}/${leaf}`;
}

function toEntry(raw) {
  const uri = typeof raw?.uri === "string" ? raw.uri : "";
  const abstract = typeof raw?.abstract === "string" ? raw.abstract : "";
  const overview = typeof raw?.overview === "string" ? raw.overview : "";
  return {
    uri,
    name: uriName(uri),
    isDir: raw?.isDir === true,
    size: typeof raw?.size === "number" ? raw.size : 0,
    modTime: typeof raw?.modTime === "string" ? raw.modTime : null,
    abstract,
    // 有没有 L0/L1：目录树据此决定要不要给「打开 L0+L1」的入口。
    hasL0: abstract.trim() !== "",
    hasL1: overview.trim() !== "",
  };
}

/**
 * 列一层目录。
 * @returns {Promise<{uri: string, root: string, entries: Array, hasMore: boolean}>}
 */
export async function listDirectory(client, uri, { root, showHidden = false, nodeLimit = 1000 } = {}) {
  const target = assertVikingUri(uri || root);
  const semantic = !/^viking:\/\/system(?:\/|$)/.test(target);
  let page;
  try {
    page = await client.ls(target, { showHidden, nodeLimit, semantic });
  } catch (error) {
    // 旧版 OV 或系统命名空间仍可能拒绝 semantic listing：退回普通目录读取。
    if (!/semantic listing output is not supported/i.test(String(error && error.message ? error.message : error))) throw error;
    page = await client.ls(target, { showHidden, nodeLimit, semantic: false });
  }
  const entries = page.entries
    .map(toEntry)
    .filter(entry => entry.uri !== "");
  return { uri: target, root: root || target, entries, hasMore: page.hasMore };
}

function isProbablyBinary(text) {
  if (text === "") return false;
  let suspicious = 0;
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index);
    if (code === 0) return true;
    if (code < 9 || (code > 13 && code < 32)) suspicious += 1;
  }
  return suspicious > text.length * 0.02;
}

/**
 * 读文件正文（L2），按大小给出三种形态。
 * @returns {Promise<object>} kind: text | binary | too-large
 */
export async function readFile(client, uri, { maxFileBytes = 1024 * 1024 } = {}) {
  const target = assertVikingUri(uri);
  const content = await client.read(target);
  const text = typeof content === "string" ? content : String(content ?? "");
  const size = Buffer.byteLength(text, "utf8");
  if (isProbablyBinary(text)) {
    return { kind: "binary", uri: target, name: uriName(target), size, preview: "" };
  }
  if (size > maxFileBytes) {
    const preview = await client.read(target, { offset: 0, limit: PREVIEW_LINES }).catch(() => text.slice(0, 20000));
    return {
      kind: "too-large",
      uri: target,
      name: uriName(target),
      size,
      preview: typeof preview === "string" ? preview : text.slice(0, 20000),
      previewLines: PREVIEW_LINES,
    };
  }
  return { kind: "text", uri: target, name: uriName(target), size, content: text };
}

/**
 * 读一层 L0/L1（生成文件带 front matter）。文件不存在时返回 null 而不是抛错：
 * 不是每个目录都生成过摘要，这是正常状态。
 */
async function readLayer(client, uri) {
  try {
    const raw = await client.read(uri);
    const text = typeof raw === "string" ? raw : String(raw ?? "");
    const parsed = splitFrontMatter(text);
    return {
      frontMatter: parsed.frontMatter,
      meta: describeMeta(parsed.meta),
      rawMeta: parsed.meta,
      body: parsed.body,
    };
  } catch (error) {
    if (error?.code === "not-found") return null;
    throw error;
  }
}

/**
 * 一个技能条目：只收真正的技能包（有 SKILL.md、名字不以 . 开头）。
 * 列表里混进来的 .skillHistory 这类目录、以及没有 SKILL.md 的目录全部丢掉。
 */
function toSkill(raw) {
  const name = typeof raw?.name === "string" ? raw.name.trim() : "";
  const uri = typeof raw?.uri === "string" ? raw.uri : "";
  const skillMdUri = typeof raw?.skill_md_uri === "string" ? raw.skill_md_uri : "";
  if (name === "" || name.startsWith(".") || uri === "" || skillMdUri === "") return null;
  return {
    name,
    uri,
    rootUri: typeof raw?.root_uri === "string" && raw.root_uri !== "" ? raw.root_uri : uri,
    skillMdUri,
    description: typeof raw?.description === "string" ? raw.description : "",
    tags: Array.isArray(raw?.tags) ? raw.tags.filter(tag => typeof tag === "string") : [],
  };
}

/**
 * 列一个技能根下的全部技能（私有根 viking://~/skills 或共享根 viking://agent/skills）。
 * OV 的 /api/v1/skills 只有 node_limit、没有分页参数，所以这里一次拉满；
 * 浏览器端再把 200 当单页大小翻页，不把 200 当总数上限。
 * @returns {Promise<{rootUri: string, skills: Array, total: number, truncated: boolean}>}
 */
export async function listSkills(client, { root = "viking://~/skills", nodeLimit = SKILL_LIST_LIMIT } = {}) {
  const target = assertVikingUri(root);
  const limit = Number.isFinite(Number(nodeLimit)) ? Math.max(1, Math.trunc(Number(nodeLimit))) : SKILL_LIST_LIMIT;
  const result = await client.request("/api/v1/skills", { target_uri: target, node_limit: limit });
  const raw = Array.isArray(result?.skills) ? result.skills : [];
  const skills = raw.map(toSkill).filter(skill => skill !== null);
  return {
    rootUri: typeof result?.root_uri === "string" && result.root_uri !== "" ? result.root_uri : target,
    skills,
    total: skills.length,
    truncated: raw.length >= limit,
  };
}

/** 包内文件路径里这些段不列：隐藏的 L0/L1 摘要、缓存目录。 */
function isSkillPathNoise(path) {
  return String(path)
    .split("/")
    .some(segment => segment === "" ? false : (segment.startsWith(".") || segment === "__pycache__"));
}

/**
 * 读一个技能的 SKILL.md 全文与包内文件路径（召回用）。
 * 不下载包，只给模型一份「有这个技能、包里有什么」的清单。
 * @returns {Promise<object>}
 */
export async function readSkill(client, { name, root = "viking://~/skills", maxFileBytes = 1024 * 1024 } = {}) {
  const skillName = typeof name === "string" ? name.trim() : "";
  if (skillName === "" || skillName === "." || skillName === ".." || !/^[A-Za-z0-9._-]{1,64}$/.test(skillName)) {
    throw new OvError("bad-request", "缺少合法的 skill 名");
  }
  const target = assertVikingUri(root);
  const result = await client.request(`/api/v1/skills/${encodeURIComponent(skillName)}`, {
    target_uri: target,
    include_content: "true",
    include_files: "true",
  });
  const skill = toSkill(result);
  if (skill === null) throw new OvError("not-found", `没有找到技能：${skillName}`);
  const rawContent = typeof result?.content === "string" ? result.content : "";
  const bytes = Buffer.byteLength(rawContent, "utf8");
  const truncated = bytes > maxFileBytes;
  const content = truncated ? rawContent.slice(0, maxFileBytes) : rawContent;
  const rawFiles = Array.isArray(result?.files) ? result.files : [];
  const fileEntries = rawFiles.filter(entry => entry?.is_dir !== true && entry?.isDir !== true);
  const files = [];
  for (const entry of fileEntries) {
    const path = typeof entry?.path === "string" ? entry.path : "";
    if (path === "" || isSkillPathNoise(path)) continue;
    files.push({ path, uri: typeof entry?.uri === "string" ? entry.uri : childUri(skill.uri, path) });
    if (files.length >= SKILL_FILES_LIMIT) break;
  }
  return {
    ...skill,
    content,
    contentBytes: bytes,
    contentTruncated: truncated,
    files,
    filesTruncated: fileEntries.length > files.length,
  };
}

/**
 * 打开一个条目：目录给 L0+L1 组合（附子项名），文件给正文。
 * @returns {Promise<object>} kind: dir | file
 */
export async function openItem(client, uri, { maxFileBytes = 1024 * 1024, nodeLimit = 1000 } = {}) {
  const target = assertVikingUri(uri);
  const stat = await client.request("/api/v1/fs/stat", { uri: target });
  const isDir = stat?.isDir === true;
  if (!isDir) {
    const file = await readFile(client, target, { maxFileBytes });
    // kind:'file' 是条目类型，内容形态单独放在 contentKind，避免两个含义撞在一个字段上。
    return {
      kind: "file",
      contentKind: file.kind,
      uri: file.uri,
      name: file.name,
      size: file.size,
      content: file.content,
      preview: file.preview,
      previewLines: file.previewLines,
    };
  }
  const [l0, l1, children] = await Promise.all([
    readLayer(client, childUri(target, L0_FILE)),
    readLayer(client, childUri(target, L1_FILE)),
    listDirectory(client, target, { nodeLimit: Math.min(nodeLimit, CHILDREN_LIMIT) }).catch(() => ({
      entries: [],
      hasMore: false,
    })),
  ]);
  return {
    kind: "dir",
    uri: target,
    name: uriName(target),
    l0,
    l1,
    children: children.entries.map(entry => ({ uri: entry.uri, name: entry.name, isDir: entry.isDir })),
    childrenHasMore: children.hasMore === true,
  };
}
