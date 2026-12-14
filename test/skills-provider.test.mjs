import assert from "node:assert/strict";
import test from "node:test";

import {
  OV_SKILL_RANK,
  SKILL_PRIVATE_ROOT,
  SKILL_PUBLIC_ROOT,
  assignCommandNames,
  buildSkillCatalog,
  commandNameOf,
  createOvSkillProvider,
  registerOvSkills,
} from "../host/skills.mjs";
import { fakeClient } from "./fake.mjs";

/** 按根返回不同技能列表的 OV 客户端。 */
function skillsClient(byRoot, files = {}) {
  return fakeClient({
    files,
    requests: {
      "/api/v1/skills": params => {
        const skills = byRoot[params.target_uri];
        if (skills instanceof Error) throw skills;
        return { root_uri: params.target_uri, skills: skills ?? [], total: (skills ?? []).length };
      },
    },
  });
}

function rawSkill(name, root, description = `介绍 ${name}`) {
  return {
    name,
    uri: `${root}/${name}`,
    root_uri: `${root}/${name}`,
    skill_md_uri: `${root}/${name}/SKILL.md`,
    description,
    tags: [],
  };
}

test("commandNameOf 只把不合规的 OV 名字折成 kebab-case", () => {
  assert.equal(commandNameOf("matlab-project-wiki"), "matlab-project-wiki");
  assert.equal(commandNameOf(" MATLAB_Wiki "), "matlab-wiki");
  assert.equal(commandNameOf("some.skill/name"), "some-skill-name");
  // 中文字符折不出来，用稳定哈希兜住；同一个名字每次结果一致。
  const chinese = commandNameOf("代码助手");
  assert.match(chinese, /^ov-skill-[a-z0-9]+$/);
  assert.equal(commandNameOf("代码助手"), chinese);
  assert.notEqual(commandNameOf("另一个中文技能"), chinese);
  // 中英混排里还能留下拉丁字母时，用它做 slug。
  assert.equal(commandNameOf("代码 wiki 助手"), "wiki");
  assert.ok(commandNameOf("a".repeat(200)).length <= 64);
});

test("assignCommandNames 同名按先后加后缀", () => {
  const assigned = assignCommandNames([{ name: "pdf" }, { name: "PDF" }, { name: "pdf" }, { name: "other" }]);
  assert.deepEqual(assigned.map(skill => skill.command), ["pdf", "pdf-2", "pdf-3", "other"]);
});

test("buildSkillCatalog 私有根优先，公共根重名带后缀", async () => {
  const client = skillsClient({
    [SKILL_PRIVATE_ROOT]: [rawSkill("pdf", SKILL_PRIVATE_ROOT)],
    [SKILL_PUBLIC_ROOT]: [rawSkill("pdf", SKILL_PUBLIC_ROOT), rawSkill("wiki", SKILL_PUBLIC_ROOT)],
  });
  const catalog = await buildSkillCatalog(client);
  assert.deepEqual(
    catalog.entries.map(entry => [entry.root, entry.name, entry.command]),
    [
      [SKILL_PRIVATE_ROOT, "pdf", "pdf"],
      [SKILL_PUBLIC_ROOT, "pdf", "pdf-2"],
      [SKILL_PUBLIC_ROOT, "wiki", "wiki"],
    ],
  );
  assert.equal(catalog.entries[1].skillMdUri, `${SKILL_PUBLIC_ROOT}/pdf/SKILL.md`);
});

test("一个根读失败不影响另一个根", async () => {
  const client = skillsClient({
    [SKILL_PRIVATE_ROOT]: new Error("no permission"),
    [SKILL_PUBLIC_ROOT]: [rawSkill("wiki", SKILL_PUBLIC_ROOT)],
  });
  const catalog = await buildSkillCatalog(client);
  assert.deepEqual(catalog.entries.map(entry => entry.name), ["wiki"]);
  const failed = catalog.roots.find(root => root.root === SKILL_PRIVATE_ROOT);
  assert.equal(failed.error, "no permission");
});

test("提供方的 list 给出注册表要的候选形状", async () => {
  const client = skillsClient({
    [SKILL_PRIVATE_ROOT]: [rawSkill("matlab-project-wiki", SKILL_PRIVATE_ROOT)],
    [SKILL_PUBLIC_ROOT]: [rawSkill("novel", SKILL_PUBLIC_ROOT, "")],
  });
  const provider = createOvSkillProvider({ client });
  assert.equal(provider.name, "openviking");
  const candidates = await provider.list();
  assert.deepEqual(candidates.map(candidate => candidate.name), ["matlab-project-wiki", "novel"]);
  for (const candidate of candidates) {
    assert.equal(candidate.provider, "openviking");
    assert.equal(candidate.source, "openviking");
    assert.equal(candidate.rank, OV_SKILL_RANK);
    assert.deepEqual(candidate.invocation, { modelInvocable: true, userInvocable: true });
    assert.ok(candidate.description.length > 0);
    assert.equal(candidate.resourceBase.kind, "opaque");
    assert.match(candidate.resourceBase.description, /viking:\/\//);
  }
  // 没有描述的技能也得给一句，DSH 的目录不接受空描述。
  assert.match(candidates[1].description, /novel/);
});

test("提供方的 get 读那一份 SKILL.md，去掉 front matter", async () => {
  const skillMd = `${SKILL_PRIVATE_ROOT}/wiki/SKILL.md`;
  const client = skillsClient(
    { [SKILL_PRIVATE_ROOT]: [rawSkill("wiki", SKILL_PRIVATE_ROOT, "写 wiki")], [SKILL_PUBLIC_ROOT]: [] },
    { [skillMd]: "---\nname: wiki\n---\n\n# wiki\n\n先读 SKILL.md。\n" },
  );
  const provider = createOvSkillProvider({ client });
  const [candidate] = await provider.list();
  const loaded = await provider.get(candidate);
  assert.equal(loaded.name, "wiki");
  assert.equal(loaded.description, "写 wiki");
  assert.equal(loaded.provider, "openviking");
  assert.equal(loaded.content, "# wiki\n\n先读 SKILL.md。\n");
  assert.match(loaded.resourceBase.description, /SKILL\.md/);
});

test("get 对不存在的技能返回 undefined，坏候选也返回 undefined", async () => {
  const client = skillsClient({ [SKILL_PRIVATE_ROOT]: [rawSkill("gone", SKILL_PRIVATE_ROOT)], [SKILL_PUBLIC_ROOT]: [] });
  const provider = createOvSkillProvider({ client });
  const [candidate] = await provider.list();
  assert.equal(await provider.get(candidate), undefined);
  assert.equal(await provider.get({ name: "gone" }), undefined);
  assert.equal(await provider.get(null), undefined);
});

test("list 在 TTL 内只读一次 OV，目录变了才通知失效", async () => {
  let now = 1_000;
  const byRoot = { [SKILL_PRIVATE_ROOT]: [rawSkill("a", SKILL_PRIVATE_ROOT)], [SKILL_PUBLIC_ROOT]: [] };
  const calls = { count: 0 };
  const client = fakeClient({
    requests: {
      "/api/v1/skills": params => {
        calls.count += 1;
        return { root_uri: params.target_uri, skills: byRoot[params.target_uri] ?? [] };
      },
    },
  });
  const invalidations = [];
  const provider = createOvSkillProvider({
    client,
    ttlMs: 100,
    now: () => now,
    invalidate: () => invalidations.push(now),
  });
  await provider.list();
  const afterFirst = calls.count;
  now += 50;
  await provider.list();
  assert.equal(calls.count, afterFirst, "TTL 内应命中缓存");

  now += 100;
  await provider.list();
  assert.ok(calls.count > afterFirst, "TTL 过后应重新读 OV");
  assert.deepEqual(invalidations, [], "目录没变不该通知失效");

  byRoot[SKILL_PRIVATE_ROOT].push(rawSkill("b", SKILL_PRIVATE_ROOT));
  now += 200;
  const changed = await provider.list();
  assert.deepEqual(changed.map(candidate => candidate.name), ["a", "b"]);
  assert.deepEqual(invalidations, [now]);
});

test("OV 读不到时返回上一次的目录，并把错误交给日志", async () => {
  let failing = false;
  const warns = [];
  const client = fakeClient({
    requests: {
      "/api/v1/skills": params => {
        if (failing) throw new Error("connect ECONNREFUSED");
        return { root_uri: params.target_uri, skills: params.target_uri === SKILL_PRIVATE_ROOT ? [rawSkill("a", SKILL_PRIVATE_ROOT)] : [] };
      },
    },
  });
  let now = 0;
  const provider = createOvSkillProvider({ client, ttlMs: 10, now: () => now, onWarn: message => warns.push(message) });
  assert.deepEqual((await provider.list()).map(candidate => candidate.name), ["a"]);
  failing = true;
  now += 100;
  assert.deepEqual((await provider.list()).map(candidate => candidate.name), ["a"]);
  // 两个根都挂了，一个根一条警告；不会每个发现周期都刷。
  assert.equal(warns.length, 2);
  for (const line of warns) assert.match(line, /ECONNREFUSED/);
});

test("list 尊重已经 abort 的 signal", async () => {
  const provider = createOvSkillProvider({ client: skillsClient({}) });
  const controller = new AbortController();
  controller.abort();
  assert.deepEqual(await provider.list({ signal: controller.signal }), []);
});

test("registerOvSkills 注册到 ctx.skills，并提供失效入口", async () => {
  let registered = null;
  const ctx = {
    skills: {
      registerProvider(create) {
        registered = create({ signal: new AbortController().signal, invalidate() {} });
        return () => {};
      },
    },
  };
  const client = skillsClient({ [SKILL_PRIVATE_ROOT]: [rawSkill("a", SKILL_PRIVATE_ROOT)], [SKILL_PUBLIC_ROOT]: [] });
  registerOvSkills(ctx, { client });
  assert.equal(registered.name, "openviking");
  assert.deepEqual((await registered.list()).map(candidate => candidate.name), ["a"]);
});
