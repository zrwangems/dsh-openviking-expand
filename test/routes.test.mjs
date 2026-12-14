import assert from "node:assert/strict";
import test from "node:test";

import { resolveConfig } from "../host/config.mjs";
import { createRouter, handleRouteRequest } from "../host/routes.mjs";
import { fakeClient, fakeReq, fakeRes } from "./fake.mjs";

function makeConfig(overrides = {}) {
  return resolveConfig({ endpoint: "http://ov.test", ...overrides });
}

async function call(router, url, method = "GET") {
  const res = fakeRes();
  const req = fakeReq(url, method);
  router(req, res);
  // createRouter 故意不返回 promise（Host 路由是回调式），等它把响应写完。
  for (let index = 0; index < 200 && !res.ended; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(res.ended, true, `响应没有结束：${url}`);
  return { status: res.statusCode, payload: res.json() };
}

test("bootstrap 暴露组件开关与根 URI", async () => {
  const router = createRouter({ config: makeConfig({ sidebar: { root: "viking://resources" } }), client: fakeClient(), fence: () => true });
  const { status, payload } = await call(router, "/openviking-expand/bootstrap");
  assert.equal(status, 200);
  assert.deepEqual(payload.result.components, { console: true, sidebar: true });
  assert.equal(payload.result.root, "viking://resources");
  assert.equal(payload.result.showHidden, false);
  assert.equal(payload.result.nodeLimit, 1000);
  assert.equal(payload.result.skillLimit, 2000);
});

test("旧设置与校验接口已移除，POST 不再接受连接配置", async () => {
  const router = createRouter({ config: makeConfig(), client: fakeClient(), fence: () => true });
  const settings = await call(router, "/openviking-expand/settings");
  assert.equal(settings.status, 404);
  const verify = await call(router, "/openviking-expand/verify", "POST");
  assert.equal(verify.status, 405);
});

test("ls 把查询参数与根交给访问层", async () => {
  const client = fakeClient({
    list: uri => ({
      entries: [{ uri: `${uri}/EMS_paper`, isDir: true, size: 0 }],
      hasMore: false,
    }),
  });
  const router = createRouter({ config: makeConfig(), client, fence: () => true });
  const { status, payload } = await call(router, "/openviking-expand/ls?uri=viking%3A%2F%2Fresources&showHidden=true");
  assert.equal(status, 200);
  assert.equal(payload.result.uri, "viking://resources");
  assert.deepEqual(payload.result.entries.map(entry => entry.name), ["EMS_paper"]);
  assert.equal(client.calls[0].options.showHidden, true);
});

test("item 缺 uri 时是 400，非法 URI 也是 400", async () => {
  const router = createRouter({ config: makeConfig(), client: fakeClient(), fence: () => true });
  const missing = await call(router, "/openviking-expand/item");
  assert.equal(missing.status, 400);
  assert.equal(missing.payload.error.code, "bad-request");

  const invalid = await call(router, "/openviking-expand/item?uri=%2Fetc%2Fpasswd");
  assert.equal(invalid.status, 400);
  assert.equal(invalid.payload.error.code, "bad-uri");
});

test("item 对目录返回 L0+L1 组合", async () => {
  const uri = "viking://resources/demo";
  const client = fakeClient({
    dirs: [uri],
    files: {
      [`${uri}/.abstract.md`]: "---\ngenerated_by:\n  component: SemanticProcessor\n---\n\n摘要正文",
      [`${uri}/.overview.md`]: "---\ndirectory: viking://resources/demo/\n---\n\n# demo",
    },
    list: () => ({ entries: [{ uri: `${uri}/子项`, isDir: true }], hasMore: false }),
  });
  const router = createRouter({ config: makeConfig(), client, fence: () => true });
  const { status, payload } = await call(router, `/openviking-expand/item?uri=${encodeURIComponent(uri)}`);
  assert.equal(status, 200);
  assert.equal(payload.result.kind, "dir");
  assert.equal(payload.result.l0.meta.component, "SemanticProcessor");
  assert.match(payload.result.l1.body, /demo/);
  assert.equal(payload.result.children.length, 1);
});

test("/skills 与 /skill 走技能接口，缺参数是 400", async () => {
  const client = fakeClient({
    requests: {
      "/api/v1/skills": params => ({
        root_uri: params.target_uri,
        skills: params.target_uri === "viking://agent/skills"
          ? [{ name: "wiki", uri: "viking://agent/skills/wiki", skill_md_uri: "viking://agent/skills/wiki/SKILL.md", description: "写 wiki" }]
          : [],
      }),
      "/api/v1/skills/wiki": () => ({
        name: "wiki",
        uri: "viking://agent/skills/wiki",
        skill_md_uri: "viking://agent/skills/wiki/SKILL.md",
        content: "# wiki",
        files: [{ path: "SKILL.md", uri: "viking://agent/skills/wiki/SKILL.md" }],
      }),
    },
  });
  const router = createRouter({ config: makeConfig(), client, fence: () => true });

  const listed = await call(router, "/openviking-expand/skills?root=" + encodeURIComponent("viking://agent/skills"));
  assert.equal(listed.status, 200);
  assert.deepEqual(listed.payload.result.skills.map(skill => skill.name), ["wiki"]);
  assert.equal(listed.payload.result.skills[0].command, "wiki");
  // 两个标准根会一起读（命令名要跨根去重），公共根这次是自己那次请求。
  assert.deepEqual(
    client.calls.filter(call => call.path === "/api/v1/skills").map(call => call.params.target_uri).sort(),
    ["viking://agent/skills", "viking://~/skills"],
  );

  const loaded = await call(router, "/openviking-expand/skill?name=wiki&root=" + encodeURIComponent("viking://agent/skills"));
  assert.equal(loaded.status, 200);
  assert.equal(loaded.payload.result.content, "# wiki");
  assert.deepEqual(loaded.payload.result.files.map(file => file.path), ["SKILL.md"]);

  const noRoot = await call(router, "/openviking-expand/skills");
  assert.equal(noRoot.status, 400);
  assert.equal(noRoot.payload.error.code, "bad-request");

  const noName = await call(router, "/openviking-expand/skill");
  assert.equal(noName.status, 400);
  assert.equal(noName.payload.error.code, "bad-request");
});

test("sidebar 关掉后 /skills 与 /skill 也是 404", async () => {
  const router = createRouter({
    config: makeConfig({ sidebar: { enabled: false } }),
    client: fakeClient(),
    fence: () => true,
  });
  for (const url of ["/openviking-expand/skills?root=viking%3A%2F%2Fresources", "/openviking-expand/skill?name=a"]) {
    const { status } = await call(router, url);
    assert.equal(status, 404, url);
  }
});

 test("fence 拒绝时返回 403，非 GET 返回 405，未知路径 404", async () => {
  const denied = createRouter({ config: makeConfig(), client: fakeClient(), fence: () => false });
  const forbidden = await call(denied, "/openviking-expand/bootstrap");
  assert.equal(forbidden.status, 403);
  assert.equal(forbidden.payload.error.code, "forbidden");

  const allowed = createRouter({ config: makeConfig(), client: fakeClient(), fence: () => true });
  const wrongMethod = await call(allowed, "/openviking-expand/bootstrap", "POST");
  assert.equal(wrongMethod.status, 405);

  const unknown = await call(allowed, "/openviking-expand/nope");
  assert.equal(unknown.status, 404);
  assert.equal(unknown.payload.error.code, "not-found");
});

test("/console 交给 console 组件自己处理；组件禁用时 404", async () => {
  let called = 0;
  const res = fakeRes();
  await handleRouteRequest({
    handlers: {},
    consoleRoute: async (req, out) => {
      called += 1;
      out.writeHead(200, { "content-type": "application/json" });
      out.end(JSON.stringify({ ok: true, handledBy: "console" }));
    },
    fence: () => true,
  }, fakeReq("/openviking-expand/console"), res);
  assert.equal(called, 1);
  assert.deepEqual(res.json(), { ok: true, handledBy: "console" });

  const disabled = fakeRes();
  await handleRouteRequest({ handlers: {}, consoleRoute: null, fence: () => true }, fakeReq("/openviking-expand/console"), disabled);
  assert.equal(disabled.statusCode, 404);
});

test("console 组件关掉后不再暴露 /console 路由", async () => {
  const router = createRouter({
    config: makeConfig({ console: { enabled: false } }),
    client: fakeClient(),
    fence: () => true,
  });
  const { status, payload } = await call(router, "/openviking-expand/console");
  assert.equal(status, 404);
  assert.match(payload.error.message, /console/);
});

// DSH 0.2.2-rc.3 起 handler 在准入后收到 peer，fence 必须用 peer 判信任：
// 旧的 connection.requestRejection 已移除，拿它的返回值当判据会全部 403。
test("fence 以准入 peer 判信任：无 peer 403，有 peer 放行并收到该 peer", async () => {
  let seenPeer;
  const router = createRouter({
    config: makeConfig(),
    client: fakeClient(),
    fence: (_req, peer) => {
      seenPeer = peer;
      return peer !== undefined && peer !== null;
    },
  });

  const denied = await call(router, "/openviking-expand/bootstrap");
  assert.equal(denied.status, 403);
  assert.equal(denied.payload.error.code, "forbidden");

  const peer = { id: "peer-1" };
  const res = fakeRes();
  router(fakeReq("/openviking-expand/bootstrap"), res, peer);
  for (let index = 0; index < 200 && !res.ended; index += 1) {
    await new Promise(resolve => setTimeout(resolve, 2));
  }
  assert.equal(res.statusCode, 200);
  assert.equal(seenPeer, peer);
});
