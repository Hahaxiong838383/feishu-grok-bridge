async (page) => {
  const checks = {}
  const failures = []
  const consoleErrors = []
  const pageErrors = []
  const failedResponses = []

  const assert = (name, condition, detail = '') => {
    checks[name] = { ok: Boolean(condition), detail }
    if (!condition) failures.push(`${name}${detail ? `: ${detail}` : ''}`)
  }

  page.on('console', (message) => {
    if (message.type() === 'error') consoleErrors.push(message.text())
  })
  page.on('pageerror', (error) => pageErrors.push(String(error.message || error)))
  page.on('response', (response) => {
    if (response.status() >= 400) failedResponses.push({ status: response.status(), url: response.url() })
  })

  await page.goto('https://ai.kidshub.cn/admin/company-ontology#architecture', { waitUntil: 'networkidle' })
  await page.waitForSelector('#wbViewport', { state: 'visible' })
  await page.waitForTimeout(900)

  assert('architecture_default', page.url().endsWith('#architecture'))
  const currentPath = page.url().replace(/^https?:\/\/[^/]+/, '').split(/[?#]/, 1)[0]
  assert('authenticated_page', currentPath !== '/admin', currentPath)
  assert('architecture_tab_active', await page.locator('[data-page-tab="architecture"]').getAttribute('aria-selected') === 'true')
  assert('overview_tab_active', await page.locator('[data-wb-mode="overview"]').getAttribute('aria-selected') === 'true')
  assert('topology_3d_disabled', await page.locator('[data-wb-mode="topology"]').isDisabled())

  const api = await page.evaluate(async () => {
    const response = await fetch('/admin/api/company-ontology', { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  })
  const status = api.body?.status
  const topology = status?.architectureContract?.viewModes?.find((item) => item.id === 'topology-3d')
  const publicHealth = await page.evaluate(async () => {
    const response = await fetch('/healthz', { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  })
  assert('status_api_200', api.status === 200, String(api.status))
  assert('public_health_200', publicHealth.status === 200, String(publicHealth.status))
  assert('release_provenance_in_sync', status?.components?.controlPlaneRelease?.state === 'in_sync', JSON.stringify(status?.components?.controlPlaneRelease))
  assert('health_release_provenance_in_sync', publicHealth.body?.release?.state === 'in_sync', JSON.stringify(publicHealth.body?.release))
  assert('release_source_commit_full', /^[a-f0-9]{40}$/.test(status?.components?.controlPlaneRelease?.sourceCommit || ''), String(status?.components?.controlPlaneRelease?.sourceCommit))
  assert('release_file_set_hash_full', /^[a-f0-9]{64}$/.test(status?.components?.controlPlaneRelease?.fileSetHash || ''), String(status?.components?.controlPlaneRelease?.fileSetHash))
  assert('release_files_match', status?.components?.controlPlaneRelease?.trackedFiles >= 6 && status?.components?.controlPlaneRelease?.mismatchCount === 0, JSON.stringify(status?.components?.controlPlaneRelease))
  assert('schema_3_3_0', status?.components?.registry?.schemaVersion === '3.3.0', String(status?.components?.registry?.schemaVersion))
  assert('registry_in_sync', status?.components?.registry?.status === 'in_sync', String(status?.components?.registry?.status))
  assert('agent_core_version', status?.components?.agentCore?.contractVersion === '2026-08-10.2', String(status?.components?.agentCore?.contractVersion))
  assert('architecture_contract_ready', status?.architectureContract?.state === 'ready', String(status?.architectureContract?.state))
  assert('topology_contract_only', topology?.availability === 'contract_only', String(topology?.availability))
  assert('domain_connector_ready', status?.components?.domain?.state === 'ready', String(status?.components?.domain?.state))
  assert('domain_connector_version', status?.components?.domain?.version === '2026-08-10.1', String(status?.components?.domain?.version))
  assert('erp_read_model_95', status?.components?.domain?.erpRecords === 95, String(status?.components?.domain?.erpRecords))
  assert('operations_read_model_38', status?.components?.domain?.operationsRecords === 38, String(status?.components?.domain?.operationsRecords))
  assert('device_read_model_57', status?.components?.domain?.deviceRecords === 57, String(status?.components?.domain?.deviceRecords))
  assert('market_read_model_369', status?.components?.domain?.marketRecords === 369, String(status?.components?.domain?.marketRecords))
  assert('action_intents_exposed', Number.isInteger(status?.components?.action?.actionIntents) && status.components.action.actionIntents >= 0, String(status?.components?.action?.actionIntents))
  assert('delivery_outbox_exposed', Number.isInteger(status?.components?.action?.deliveryOutbox) && status.components.action.deliveryOutbox >= 0, String(status?.components?.action?.deliveryOutbox))
  assert('capability_governance_contract_only', status?.components?.capabilityGovernance?.state === 'planned' && status?.components?.capabilityGovernance?.contractVersion === '1.0.0', JSON.stringify(status?.components?.capabilityGovernance))

  for (const nodeId of ['domain-connector', 'operating-model', 'erp-read-model', 'market-read-model', 'product-domain', 'device', 'operations-domain', 'market-domain', 'architecture-contract', 'capability-governance']) {
    assert(`node_${nodeId}`, await page.locator(`#wbOverview [data-wb-node="${nodeId}"]`).count() === 1)
  }

  const pointerEvents = await page.evaluate(() => ({
    lines: getComputedStyle(document.querySelector('.wb-overview-lines')).pointerEvents,
    band: getComputedStyle(document.querySelector('.wb-overview-band')).pointerEvents,
    plane: getComputedStyle(document.querySelector('.wb-plane')).pointerEvents,
    planeNode: getComputedStyle(document.querySelector('.wb-plane .wb-node')).pointerEvents,
  }))
  assert('lines_do_not_capture_clicks', pointerEvents.lines === 'none', pointerEvents.lines)
  assert('bands_do_not_capture_clicks', pointerEvents.band === 'none', pointerEvents.band)
  assert('planes_do_not_capture_clicks', pointerEvents.plane === 'none', pointerEvents.plane)
  assert('plane_cards_capture_clicks', pointerEvents.planeNode === 'auto', pointerEvents.planeNode)

  const overlapCount = await page.evaluate(() => {
    const boxes = Array.from(document.querySelectorAll('#wbOverview .wb-node')).map((node) => {
      const rect = node.getBoundingClientRect()
      return { id: node.dataset.wbNode, left: rect.left, right: rect.right, top: rect.top, bottom: rect.bottom }
    })
    let overlaps = 0
    for (let left = 0; left < boxes.length; left += 1) {
      for (let right = left + 1; right < boxes.length; right += 1) {
        const width = Math.min(boxes[left].right, boxes[right].right) - Math.max(boxes[left].left, boxes[right].left)
        const height = Math.min(boxes[left].bottom, boxes[right].bottom) - Math.max(boxes[left].top, boxes[right].top)
        if (width > 2 && height > 2) overlaps += 1
      }
    }
    return overlaps
  })
  assert('overview_nodes_do_not_overlap', overlapCount === 0, String(overlapCount))

  const edgeLayering = await page.evaluate(() => {
    const svg = document.querySelector('#wbOverview .wb-overview-lines')
    const children = Array.from(svg?.children || [])
    const haloIndexes = children.map((child, index) => child.classList?.contains('wb-edge-halo') ? index : -1).filter((index) => index >= 0)
    const lineIndexes = children.map((child, index) => child.classList?.contains('wb-edge-group') ? index : -1).filter((index) => index >= 0)
    return {
      halos: haloIndexes.length,
      lines: lineIndexes.length,
      halosBeforeLines: haloIndexes.length > 0 && lineIndexes.length > 0 && Math.max(...haloIndexes) < Math.min(...lineIndexes),
    }
  })
  assert('edge_halo_count_matches_lines', edgeLayering.halos === edgeLayering.lines && edgeLayering.lines > 0, JSON.stringify(edgeLayering))
  assert('edge_halos_render_below_all_colored_lines', edgeLayering.halosBeforeLines, JSON.stringify(edgeLayering))

  const routeGeometry = await page.evaluate(() => {
    const edges = Array.from(document.querySelectorAll('#wbOverview .wb-edge-group'))
    if (edges.some((edge) => !edge.dataset.wbRoute)) return { available: false, badPorts: [], collisions: [] }
    const boxes = Object.fromEntries(Array.from(document.querySelectorAll('#wbOverview [data-wb-node]')).map((node) => [
      node.dataset.wbNode,
      { x: node.offsetLeft, y: node.offsetTop, w: node.offsetWidth, h: node.offsetHeight },
    ]))
    const onBoundary = ([x, y], box) => {
      const withinX = x >= box.x && x <= box.x + box.w
      const withinY = y >= box.y && y <= box.y + box.h
      return (withinX && (y === box.y || y === box.y + box.h)) || (withinY && (x === box.x || x === box.x + box.w))
    }
    const intersects = ([startX, startY], [endX, endY], box, margin = 4) => {
      const left = box.x - margin
      const right = box.x + box.w + margin
      const top = box.y - margin
      const bottom = box.y + box.h + margin
      if (startX === endX) {
        return startX > left && startX < right
          && Math.max(Math.min(startY, endY), top) < Math.min(Math.max(startY, endY), bottom)
      }
      if (startY === endY) {
        return startY > top && startY < bottom
          && Math.max(Math.min(startX, endX), left) < Math.min(Math.max(startX, endX), right)
      }
      return true
    }
    const badPorts = []
    const collisions = []
    for (const edge of edges) {
      const points = edge.dataset.wbRoute.split(' ').map((point) => point.split(',').map(Number))
      const from = edge.dataset.wbFrom
      const to = edge.dataset.wbTo
      if (!onBoundary(points[0], boxes[from])) badPorts.push(`${from}:${to}:source`)
      if (!onBoundary(points.at(-1), boxes[to])) badPorts.push(`${from}:${to}:target`)
      for (let index = 1; index < points.length; index += 1) {
        for (const [nodeId, box] of Object.entries(boxes)) {
          if (nodeId === from || nodeId === to) continue
          if (intersects(points[index - 1], points[index], box)) collisions.push(`${from}:${to}:${nodeId}`)
        }
      }
    }
    return { available: true, badPorts, collisions }
  })
  assert('edge_ports_land_on_card_boundaries', !routeGeometry.available || routeGeometry.badPorts.length === 0, JSON.stringify(routeGeometry.badPorts))
  assert('edges_do_not_cross_unrelated_cards', !routeGeometry.available || routeGeometry.collisions.length === 0, JSON.stringify(routeGeometry.collisions))

  const viewport = page.locator('#wbViewport')
  const viewportBox = await viewport.boundingBox()
  const transform = () => page.locator('#wbWorld').evaluate((element) => element.style.transform)
  const startTransform = await transform()
  await page.mouse.move(viewportBox.x + 18, viewportBox.y + 18)
  await page.mouse.down({ button: 'left' })
  await page.mouse.move(viewportBox.x + 98, viewportBox.y + 78, { steps: 5 })
  await page.mouse.up({ button: 'left' })
  assert('left_drag_does_not_pan', await transform() === startTransform)

  await page.mouse.move(viewportBox.x + 24, viewportBox.y + 24)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(viewportBox.x + 104, viewportBox.y + 84, { steps: 5 })
  await page.mouse.up({ button: 'right' })
  const rightDragTransform = await transform()
  assert('right_drag_pans', rightDragTransform !== startTransform)

  await viewport.hover({ position: { x: Math.round(viewportBox.width / 2), y: Math.round(viewportBox.height / 2) } })
  const beforeTrackpadPan = await transform()
  await page.mouse.wheel(70, 55)
  await page.waitForTimeout(120)
  assert('wheel_pan_changes_transform', await transform() !== beforeTrackpadPan)

  const beforeScale = await page.locator('[data-wb-scale]').textContent()
  await page.evaluate(() => {
    const viewportElement = document.getElementById('wbViewport')
    const rect = viewportElement.getBoundingClientRect()
    viewportElement.dispatchEvent(new WheelEvent('wheel', {
      bubbles: true,
      cancelable: true,
      ctrlKey: true,
      deltaY: -120,
      clientX: rect.left + rect.width / 2,
      clientY: rect.top + rect.height / 2,
    }))
  })
  await page.waitForTimeout(120)
  assert('pinch_zoom_changes_scale', await page.locator('[data-wb-scale]').textContent() !== beforeScale)

  await page.locator('[data-wb-action="fit"]').click()
  await page.locator('#wbOverview [data-wb-node="domain-connector"]').click()
  await page.waitForTimeout(600)
  assert('node_click_opens_drawer', await page.locator('#wbDrawer').evaluate((element) => element.classList.contains('on')))
  assert('node_click_selects_card', await page.locator('#wbOverview [data-wb-node="domain-connector"]').evaluate((element) => element.classList.contains('is-selected')))

  const focusDistance = await page.evaluate(() => {
    const viewportElement = document.getElementById('wbViewport')
    const drawer = document.getElementById('wbDrawer')
    const selected = document.querySelector('#wbOverview [data-wb-node="domain-connector"]')
    const viewportRect = viewportElement.getBoundingClientRect()
    const selectedRect = selected.getBoundingClientRect()
    const drawerWidth = drawer.classList.contains('on') ? drawer.offsetWidth + 24 : 0
    const targetX = viewportRect.left + (viewportElement.clientWidth - drawerWidth) / 2
    const targetY = viewportRect.top + viewportElement.clientHeight / 2
    return Math.hypot(targetX - (selectedRect.left + selectedRect.width / 2), targetY - (selectedRect.top + selectedRect.height / 2))
  })
  assert('selected_node_centered_in_effective_canvas', focusDistance <= 12, String(focusDistance))

  const focusedViewportBox = await viewport.boundingBox()
  await page.mouse.move(focusedViewportBox.x + 30, focusedViewportBox.y + 30)
  await page.mouse.down({ button: 'right' })
  await page.mouse.move(focusedViewportBox.x + 95, focusedViewportBox.y + 85, { steps: 5 })
  await page.mouse.up({ button: 'right' })
  assert('manual_pan_keeps_drawer', await page.locator('#wbDrawer').evaluate((element) => element.classList.contains('on')))
  assert('manual_pan_keeps_selection', await page.locator('#wbOverview [data-wb-node="domain-connector"]').evaluate((element) => element.classList.contains('is-selected')))
  assert('manual_pan_unlocks_focus', await page.locator('[data-wb-action="focus-lock"]').getAttribute('aria-pressed') === 'false')

  await page.locator('[data-wb-action="clear"]').click()
  const search = page.locator('[data-wb-search]')
  await search.fill('Market Read Model')
  await search.press('Enter')
  await page.waitForTimeout(600)
  assert('search_focuses_new_domain_node', await page.locator('#wbOverview [data-wb-node="market-read-model"]').evaluate((element) => element.classList.contains('is-selected')))

  await page.locator('[data-wb-action="clear"]').click()
  await page.locator('[data-wb-mode="depth"]').click()
  await page.waitForTimeout(500)
  assert('depth_tab_active', await page.locator('[data-wb-mode="depth"]').getAttribute('aria-selected') === 'true')
  const planes = page.locator('#wbDepth .wb-plane')
  assert('depth_has_z0_to_z4', await planes.count() === 5, String(await planes.count()))
  for (let index = 0; index < await planes.count(); index += 1) {
    const representative = planes.nth(index).locator('[data-wb-node]').first()
    assert(`depth_plane_${index}_has_clickable_card`, await representative.count() === 1)
    await representative.click()
    await page.waitForTimeout(180)
    assert(`depth_plane_${index}_opens_drawer`, await page.locator('#wbDrawer').evaluate((element) => element.classList.contains('on')))
    await page.locator('[data-wb-action="clear"]').click()
  }

  await page.locator('[data-page-tab="runtime"]').click()
  await page.waitForTimeout(150)
  assert('runtime_hash', page.url().endsWith('#runtime'))
  assert('runtime_tab_active', await page.locator('[data-page-tab="runtime"]').getAttribute('aria-selected') === 'true')
  assert('runtime_panel_visible', await page.locator('[data-page-view="runtime"]').evaluate((element) => element.classList.contains('on')))
  await page.waitForFunction(() => document.querySelectorAll('#components .card').length === 12)
  const runtimeTruth = await page.evaluate(() => ({
    schema: document.getElementById('truthSchema')?.textContent,
    registry: document.getElementById('truthRegistry')?.textContent,
    agent: document.getElementById('truthAgent')?.textContent,
    domain: document.getElementById('truthDomain')?.textContent,
    erp: document.getElementById('truthErp')?.textContent,
    erpSplit: document.getElementById('truthErpSplit')?.textContent,
    market: document.getElementById('truthMarket')?.textContent,
    actionIntent: document.getElementById('truthActionIntent')?.textContent,
    outbox: document.getElementById('truthOutbox')?.textContent,
    writebackClosed: Array.from(document.querySelectorAll('.truth-card .kv')).some((item) => item.textContent.includes('写回关闭') && item.textContent.includes('closed')),
    componentTitles: Array.from(document.querySelectorAll('#components .card h3')).map((item) => item.textContent.trim()),
  }))
  assert('runtime_truth_schema', runtimeTruth.schema === '3.3.0', runtimeTruth.schema)
  assert('runtime_truth_registry', runtimeTruth.registry === 'in_sync', runtimeTruth.registry)
  assert('runtime_truth_agent', runtimeTruth.agent === '2026-08-10.2', runtimeTruth.agent)
  assert('runtime_truth_domain', runtimeTruth.domain === '2026-08-10.1 / read_only', runtimeTruth.domain)
  assert('runtime_truth_erp', runtimeTruth.erp === '95', runtimeTruth.erp)
  assert('runtime_truth_operations_device', runtimeTruth.erpSplit === '38 / 57', runtimeTruth.erpSplit)
  assert('runtime_truth_market', runtimeTruth.market === '369', runtimeTruth.market)
  assert('runtime_truth_action_intent', runtimeTruth.actionIntent === String(status.components.action.actionIntents), runtimeTruth.actionIntent)
  assert('runtime_truth_outbox', runtimeTruth.outbox === String(status.components.action.deliveryOutbox), runtimeTruth.outbox)
  assert('runtime_truth_writeback_closed', runtimeTruth.writebackClosed)
  assert('runtime_has_12_component_cards', runtimeTruth.componentTitles.length === 12, JSON.stringify(runtimeTruth.componentTitles))
  assert('runtime_has_release_provenance_card', runtimeTruth.componentTitles.includes('H 控制面发布'), JSON.stringify(runtimeTruth.componentTitles))
  for (const title of ['QNAP Foundation', 'H-Lite / 飞书', 'Agent Core', 'H 引擎', 'Ontology Registry', '能力治理', 'Work Protocol', 'Practice Protocol', 'Knowledge Connector', 'Domain Connector', 'Action Gateway']) {
    assert(`runtime_component_${title}`, runtimeTruth.componentTitles.includes(title), JSON.stringify(runtimeTruth.componentTitles))
  }

  await page.locator('[data-page-tab="approvals"]').click()
  await page.waitForTimeout(150)
  assert('approvals_hash', page.url().endsWith('#approvals'))
  assert('approvals_tab_active', await page.locator('[data-page-tab="approvals"]').getAttribute('aria-selected') === 'true')
  assert('approvals_panel_visible', await page.locator('[data-page-view="approvals"]').evaluate((element) => element.classList.contains('on')))
  await page.waitForFunction(() => document.querySelectorAll('#sourceApprovalList [data-approval-kind="source"]').length === 8)
  await page.waitForFunction(() => document.querySelectorAll('#p003ApprovalList [data-approval-kind="p003"]').length === 36)
  const initialApproval = await page.evaluate(async () => {
    const response = await fetch('/admin/api/company-ontology/approvals', { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  })
  assert('approval_api_200', initialApproval.status === 200, String(initialApproval.status))
  assert('approval_engineering_simulation', initialApproval.body?.approvals?.mode === 'engineering_simulation', String(initialApproval.body?.approvals?.mode))
  assert('approval_has_8_sources', initialApproval.body?.approvals?.sourceItems?.length === 8, String(initialApproval.body?.approvals?.sourceItems?.length))
  assert('approval_has_36_p003_relations', initialApproval.body?.approvals?.p003Items?.length === 36, String(initialApproval.body?.approvals?.p003Items?.length))
  assert('approval_production_eligible_false_initial', initialApproval.body?.approvals?.summary?.productionApprovalEligible === false)
  assert('approval_production_gate_false_initial', initialApproval.body?.approvals?.summary?.productionGateSatisfied === false)
  assert('approval_p003_inactive_initial', initialApproval.body?.approvals?.p003Items?.every((item) => item.activationStatus === 'inactive') === true)

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '填充推荐模拟决策' }).click()
  await page.waitForFunction(() => document.getElementById('sourceApprovalMetric')?.textContent === '8/8')
  await page.waitForFunction(() => document.getElementById('p003ApprovalMetric')?.textContent === '36/36')
  const recommendedApproval = await page.evaluate(async () => {
    const response = await fetch('/admin/api/company-ontology/approvals', { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  })
  assert('approval_recommendations_fill_8_sources', recommendedApproval.body?.approvals?.summary?.sourceCompleted === 8)
  assert('approval_recommendations_fill_36_p003', recommendedApproval.body?.approvals?.summary?.p003Completed === 36)
  assert('approval_engineering_simulation_complete', recommendedApproval.body?.approvals?.summary?.engineeringSimulationComplete === true)
  assert('approval_production_eligible_false_after_fill', recommendedApproval.body?.approvals?.summary?.productionApprovalEligible === false)
  assert('approval_production_gate_false_after_fill', recommendedApproval.body?.approvals?.summary?.productionGateSatisfied === false)
  assert('approval_p003_stays_inactive_after_fill', recommendedApproval.body?.approvals?.p003Items?.every((item) => item.activationStatus === 'inactive') === true)

  page.once('dialog', (dialog) => dialog.accept())
  await page.getByRole('button', { name: '重置模拟' }).click()
  await page.waitForFunction(() => document.getElementById('sourceApprovalMetric')?.textContent === '0/8')
  await page.waitForFunction(() => document.getElementById('p003ApprovalMetric')?.textContent === '0/36')
  const resetApproval = await page.evaluate(async () => {
    const response = await fetch('/admin/api/company-ontology/approvals', { cache: 'no-store' })
    return { status: response.status, body: await response.json() }
  })
  assert('approval_reset_8_sources', resetApproval.body?.approvals?.summary?.sourceCompleted === 0)
  assert('approval_reset_36_p003', resetApproval.body?.approvals?.summary?.p003Completed === 0)
  assert('approval_production_gate_false_after_reset', resetApproval.body?.approvals?.summary?.productionGateSatisfied === false)

  await page.locator('[data-page-tab="architecture"]').click()
  await page.waitForTimeout(150)
  assert('architecture_return', page.url().endsWith('#architecture'))

  const overflow = await page.evaluate(() => ({
    document: document.documentElement.scrollWidth - document.documentElement.clientWidth,
    body: document.body.scrollWidth - document.body.clientWidth,
  }))
  assert('no_horizontal_overflow', overflow.document === 0 && overflow.body === 0, JSON.stringify(overflow))
  assert('console_errors_zero', consoleErrors.length === 0, JSON.stringify(consoleErrors))
  assert('page_errors_zero', pageErrors.length === 0, JSON.stringify(pageErrors))
  assert('failed_responses_zero', failedResponses.length === 0, JSON.stringify(failedResponses))

  const result = {
    ok: failures.length === 0,
    checkedAt: new Date().toISOString(),
    url: page.url(),
    checks,
    metrics: {
      overlapCount,
      edgeHaloCount: edgeLayering.halos,
      edgeLineCount: edgeLayering.lines,
      edgeHalosBeforeLines: edgeLayering.halosBeforeLines,
      edgeGeometryAvailable: routeGeometry.available,
      edgePortFailures: routeGeometry.badPorts.length,
      edgeCardCollisions: routeGeometry.collisions.length,
      focusDistance,
      consoleErrors: consoleErrors.length,
      pageErrors: pageErrors.length,
      failedResponses: failedResponses.length,
      horizontalOverflow: overflow,
      runtimeComponentCards: runtimeTruth.componentTitles.length,
      approvalSourceItems: initialApproval.body?.approvals?.sourceItems?.length || 0,
      approvalP003Items: initialApproval.body?.approvals?.p003Items?.length || 0,
    },
    failures,
  }
  if (!result.ok) throw new Error(JSON.stringify(result))
  return result
}
