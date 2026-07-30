/** 服务鉴权通道使用的 L0 发布入口：层级与归属固定，调用方不能越权改写。 */
export async function publishPlatformSkill(skillsStore, body = {}) {
  const result = await skillsStore.upsertContent({
    name: String(body.name || '').trim(),
    content: String(body.content || ''),
    layer: 'platform',
    origin: { type: 'owner-publish', sourceUrl: 'verified owner skill promotion' },
    summaryZh: String(body.summaryZh || '').trim(),
    createdBy: 'admin',
  })
  if (!result.ok) return result
  return {
    ok: true,
    key: result.key,
    name: result.skill.name,
    layer: result.skill.layer,
    status: result.skill.status,
    sha256: result.skill.sha256,
    size: result.skill.size,
    changed: result.changed,
    followedForks: result.followedForks || 0,
  }
}
