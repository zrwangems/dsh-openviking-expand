/**
 * sidebar 组件：viking:// 目录树的数据路由（/openviking-expand/*，bootstrap / ls / item）
 * 和 OV 技能的注册（把两个技能根接成 DSH 原生 skill 提供方）。
 *
 * 这是一个独立的 Cordis 插件行：关闭时不注册任何路由、不要求 Web 服务存在。
 * 与 console 共享同一个前缀，由 shared/active.mjs 协调归属（sidebar 在时优先由它拥有）。
 *
 * `ctx.skills` 是可选的：DSH 0.3 起才有这个服务。没有时只挂路由（资源树照用），
 * 有它时顺手把 OV 技能注册进去，`/技能名` 和 skill 工具才会认得它们。
 */
import { resolveConfig } from "../../config.mjs";
import { createConnectionPool } from "../../routes.mjs";
import { registerOvSkills } from "../../skills.mjs";
import { registerComponent } from "../shared/active.mjs";

export const name = "openviking-expand-sidebar";

/** 不强制任何服务；只有真正挂载路由时才注入 webServer / connection。 */
export const inject = [];

/** 一条 OV 技能真正变成 DSH skill 的地方。 */
function mountSkills(ctx, input) {
  const logger = typeof ctx.logger === "object" && ctx.logger !== null ? ctx.logger : null;
  try {
    const config = resolveConfig(input);
    const client = createConnectionPool(config)({});
    registerOvSkills(ctx, { client, nodeLimit: config.sidebar.skillLimit, logger });
  } catch (error) {
    // 例如同一层里已经有一份 openviking 提供方（重复加载）：只记日志，资源树照用。
    if (logger !== null && typeof logger.warn === "function") {
      logger.warn(`OpenViking 技能注册失败：${String(error?.message ?? error)}`);
    }
  }
}

export function apply(ctx, input = {}) {
  registerComponent("sidebar", ctx, input);
  if (ctx === undefined || ctx === null || typeof ctx.inject !== "function") return;
  // 等到 ctx.skills 出现再注册；这一行在别的 DSH 版本里也不会挡住资源树。
  ctx.inject(["skills"], scoped => mountSkills(scoped, input));
}
