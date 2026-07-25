/**
 * H 平台版本号 —— 单一真源。
 *
 * 控制台 / 用户界面顶栏都从这里取，改版本只改这一处。
 * 执行面（dev198 bridge）自己的版本在其 package.json，两者独立演进：
 * 控制面是网页 + 开通/权限编排，执行面是飞书长连接 + agent 运行时。
 */
export const H_VERSION = 'v1.4.0'

/** 版本变更时手动更新（构建期没有 CI 注入，硬编码比假装自动更诚实）。 */
export const H_RELEASED_AT = '2026-07-25'
