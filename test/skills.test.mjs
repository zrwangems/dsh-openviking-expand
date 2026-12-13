import assert from "node:assert/strict";
import test from "node:test";

import { listSkills, readSkill } from "../host/viking-fs.mjs";
import { fakeClient } from "./fake.mjs";

function skillsClient(skills, detail = null) {
  return fakeClient({
    requests: {
      "/api/v1/skills": () => ({ root_uri: "viking://agent/skills", skills, total: skills.length }),
      ...(detail === null
        ? {}
        : { [`/api/v1/skills/${detail.name}`]: () => detail }),
    },
  });
}

test("listSkills 映射技能字段并丢掉点开头、没有 SKILL.md 的目录", async () => {
  const client = skillsClient([
    {
      type: "skill",
      name: "matlab-project-wiki",
      uri: "viking://agent/skills/matlab-project-wiki",
      root_uri: "viking://agent/skills/matlab-project-wiki",
      skill_md_uri: "viking://agent/skills/matlab-project-wiki/SKILL.md",
      description: "Compile MATLAB projects",
      tags: ["matlab", 42],
    },
    { name: ".skillHistory", uri: "viking://agent/skills/.skillHistory", skill_md_uri: "viking://agent/skills/.skillHistory/SKILL.md" },
    { name: "no-skill-md", uri: "viking://agent/skills/no-skill-md", skill_md_uri: "" },
    { name: "", uri: "viking://agent/skills/empty" },
  ]);
  const result = await listSkills(client, { root: "viking://agent/skills" });
  assert.equal(result.rootUri, "viking://agent/skills");
  assert.deepEqual(result.skills.map(skill => skill.name), ["matlab-project-wiki"]);
  assert.deepEqual(result.skills[0].tags, ["matlab"]);
  assert.equal(result.skills[0].skillMdUri, "viking://agent/skills/matlab-project-wiki/SKILL.md");
  assert.equal(result.total, 1);
  assert.equal(result.truncated, false);
  assert.equal(client.calls[0].params.target_uri, "viking://agent/skills");
  assert.equal(client.calls[0].params.node_limit, 2000);
});

test("listSkills 的 node_limit 可调，拉满一页时标记 truncated", async () => {
  const skills = [
    { name: "a", uri: "viking://agent/skills/a", skill_md_uri: "viking://agent/skills/a/SKILL.md" },
    { name: "b", uri: "viking://agent/skills/b", skill_md_uri: "viking://agent/skills/b/SKILL.md" },
  ];
  const client = skillsClient(skills);
  const result = await listSkills(client, { root: "viking://agent/skills", nodeLimit: 2 });
  assert.equal(result.skills.length, 2);
  assert.equal(result.truncated, true);
  assert.equal(client.calls[0].params.node_limit, 2);
});

test("listSkills 拒绝非 viking:// 根", async () => {
  await assert.rejects(() => listSkills(fakeClient(), { root: "/etc" }), /只接受 viking:\/\//);
  await assert.rejects(() => listSkills(fakeClient(), { root: "viking://agent/skills/../x" }), /路径段/);
});

test("readSkill 给 SKILL.md 全文 + 过滤后的包内文件路径", async () => {
  const detail = {
    type: "skill",
    name: "matlab-project-wiki",
    uri: "viking://agent/skills/matlab-project-wiki",
    root_uri: "viking://agent/skills/matlab-project-wiki",
    skill_md_uri: "viking://agent/skills/matlab-project-wiki/SKILL.md",
    description: "Compile MATLAB projects",
    tags: ["matlab"],
    content: "---\nname: matlab-project-wiki\n---\n\n# MATLAB\n",
    files: [
      { path: "SKILL.md", uri: "viking://agent/skills/matlab-project-wiki/SKILL.md", is_dir: false, kind: "definition" },
      { path: ".abstract.md", uri: "viking://agent/skills/matlab-project-wiki/.abstract.md", is_dir: false },
      { path: "scripts", uri: "viking://agent/skills/matlab-project-wiki/scripts", is_dir: true },
      { path: "scripts/inspect.py", uri: "viking://agent/skills/matlab-project-wiki/scripts/inspect.py", is_dir: false },
      { path: "scripts/__pycache__/inspect.pyc", uri: "viking://agent/skills/matlab-project-wiki/scripts/__pycache__/inspect.pyc", is_dir: false },
    ],
  };
  const client = skillsClient([], detail);
  const result = await readSkill(client, { name: "matlab-project-wiki", root: "viking://agent/skills" });
  assert.match(result.content, /# MATLAB/);
  assert.equal(result.contentTruncated, false);
  assert.deepEqual(result.files.map(file => file.path), ["SKILL.md", "scripts/inspect.py"]);
  assert.equal(result.files[1].uri, "viking://agent/skills/matlab-project-wiki/scripts/inspect.py");
  assert.equal(client.calls[0].params.target_uri, "viking://agent/skills");
  assert.equal(client.calls[0].params.include_content, "true");
  assert.equal(client.calls[0].params.include_files, "true");
});

test("readSkill 按 maxFileBytes 截断 SKILL.md", async () => {
  const detail = {
    name: "big-skill",
    uri: "viking://~/skills/big-skill",
    skill_md_uri: "viking://~/skills/big-skill/SKILL.md",
    content: "x".repeat(500),
    files: [],
  };
  const result = await readSkill(skillsClient([], detail), { name: "big-skill", maxFileBytes: 100 });
  assert.equal(result.content.length, 100);
  assert.equal(result.contentTruncated, true);
});

test("readSkill 校验技能名，缺 SKILL.md 的技能视为不存在", async () => {
  await assert.rejects(() => readSkill(fakeClient(), { name: "../etc" }), /合法的 skill 名/);
  await assert.rejects(() => readSkill(fakeClient(), { name: "" }), /合法的 skill 名/);
  const noSkill = { name: "empty-dir", uri: "viking://~/skills/empty-dir", skill_md_uri: "", content: "" };
  await assert.rejects(
    () => readSkill(skillsClient([], noSkill), { name: "empty-dir" }),
    /没有找到技能/,
  );
});
