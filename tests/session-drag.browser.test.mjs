import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import net from 'node:net'

// Run with: node --test tests/session-drag.browser.test.mjs
// CHROME_PATH can point to a Chromium executable on any platform.
const chromePath = process.env.CHROME_PATH ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync)

const MIME = 'application/x-dsh-session'

test('recent-session rows speak the official session drag protocol for both drop targets', { timeout: 30_000 }, async (t) => {
  assert.ok(chromePath, 'Set CHROME_PATH to a Chromium executable')
  const bundle = readFileSync(new URL('../lib/client.js', import.meta.url), 'utf8')
  const reactUmd = readFileSync(new URL('../node_modules/react/umd/react.production.min.js', import.meta.url), 'utf8')
  const reactDomUmd = readFileSync(new URL('../node_modules/react-dom/umd/react-dom.production.min.js', import.meta.url), 'utf8')

  const port = await new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
  const profile = mkdtempSync(join(tmpdir(), 'dsh-session-drag-test-'))
  const chrome = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu',
    '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' })
  const exited = new Promise((resolve) => chrome.once('exit', resolve))
  let socket
  try {
    let tabs
    for (let i = 0; i < 240; i++) {
      try {
        tabs = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json()
        break
      } catch { await new Promise((resolve) => setTimeout(resolve, 125)) }
    }
    assert.ok(tabs, 'Chromium must start its debugging endpoint')
    socket = new WebSocket(tabs.find((tab) => tab.type === 'page').webSocketDebuggerUrl)
    await new Promise((resolve, reject) => { socket.onopen = resolve; socket.onerror = reject })
    let nextId = 0
    const pending = new Map()
    socket.onmessage = (event) => {
      const result = JSON.parse(event.data)
      const request = pending.get(result.id)
      if (!request) return
      pending.delete(result.id)
      if (result.error) request.reject(new Error(JSON.stringify(result.error)))
      else request.resolve(result.result)
    }
    const send = (method, params = {}) => new Promise((resolve, reject) => {
      const id = ++nextId
      pending.set(id, { resolve, reject })
      socket.send(JSON.stringify({ id, method, params }))
    })
    const evaluate = async (expression) => {
      const result = await send('Runtime.evaluate', { expression, returnByValue: true, awaitPromise: true })
      assert.equal(result.exceptionDetails, undefined, JSON.stringify(result.exceptionDetails))
      return result.result.value
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 1400, height: 800, deviceScaleFactor: 1, mobile: false })

    await evaluate(`
      document.body.style.margin = '0'
      document.body.innerHTML = \`
        <div class="host_sidebarCol" style="position:fixed;left:0;top:0;width:300px;height:780px;display:flex;flex-direction:column">
          <div class="host_regionArea" style="flex:1 1 auto;min-height:0"></div>
          <div class="host_footerActions" style="height:40px;flex:none;display:flex"><div id="slot" style="width:100%"></div></div>
        </div>
        <div style="position:fixed;left:300px;top:0;right:0;bottom:0">
          <div id="composer" data-composer-card style="position:absolute;left:40px;bottom:20px;width:600px;height:150px">
            <div data-composer-input contenteditable="true" style="width:100%;height:70px">draft</div>
          </div>
          <div id="right-panel" data-sidebar-right-panel data-sidebar-right-session="s-current" data-sidebar-right-open
               style="position:absolute;right:0;top:40px;width:360px;height:700px">
            <div data-dockkit-pane="pane-1" style="width:100%;height:100%">pane</div>
          </div>
        </div>\`
      window.fetch = () => Promise.resolve({ ok: false, json: () => Promise.resolve(null) })
      window.__ModuleLoader__ = { load(definition) { window.__pluginDefinition = definition } }
    `)

    await evaluate(reactUmd)
    await evaluate(reactDomUmd)
    await evaluate(bundle)
    assert.equal(await evaluate('window.__pluginDefinition.id'), '@yfwu2020/dsh-recent-sessions')

    const state = await evaluate(`(async () => {
      const now = Date.now()
      const snapshot = (value) => ({ getSnapshot: () => value, subscribe: () => () => {} })
      const services = {
        sessions: { list: snapshot({ byId: {
          's-alpha': { sessionId: 's-alpha', title: '引用候选对话', updatedAt: now - 60_000, blank: false },
          's-beta': { sessionId: 's-beta', title: '侧栏候选对话', updatedAt: now - 120_000, blank: false },
          's-current': { sessionId: 's-current', title: '当前对话', updatedAt: now - 180_000, blank: false, retainedBy: { mainView: 1 } },
          's-blank': { sessionId: 's-blank', title: '', updatedAt: now - 30_000, blank: true },
        } }) },
        workspaces: { list: snapshot({
          items: [{ workspaceId: 'w1', title: '测试工作区', sessionIds: ['s-alpha', 's-beta', 's-current', 's-blank'] }],
          archivedSessionIds: [], pinnedSessionIds: [],
        }) },
        uiSession: { sessionStatus: snapshot(new Map()) },
      }
      window.__registrations = []
      window.__disposers = []
      const plugin = window.__pluginDefinition.factory((id) => {
        if (id === 'react') return React
        if (id === 'react-dom') return ReactDOM
        throw new Error('unexpected external: ' + id)
      })
      window.__testPlugin = plugin
      plugin.apply({
        slots: {
          inject(name, factory) { return factory() },
          register(options, component) { window.__registrations.push({ options, component }); return () => {} },
        },
        effect(fn) { const dispose = fn(); if (typeof dispose === 'function') window.__disposers.push(dispose); return dispose },
        get(name) { return services[name] },
      })
      await new Promise((resolve) => setTimeout(resolve, 20))
      const registration = window.__registrations[0]
      const root = ReactDOM.createRoot(document.getElementById('slot'))
      window.__testRoot = root
      root.render(React.createElement(registration.component, { wide: true }))
      const waitFor = async (fn, label) => {
        const start = performance.now()
        while (performance.now() - start < 3000) {
          const value = fn()
          if (value) return value
          await new Promise((resolve) => setTimeout(resolve, 16))
        }
        throw new Error('timed out waiting for ' + label)
      }
      window.__waitFor = waitFor
      const trigger = await waitFor(() => document.querySelector('.dsh-rs__trigger'), 'the recent-sessions trigger')
      trigger.click()
      await waitFor(() => document.querySelector('.dsh-rs__float .dsh-rs__row'), 'the recent-sessions rows')
      await new Promise((resolve) => setTimeout(resolve, 80))

      window.__dragStarts = []
      window.__dropLog = []
      window.__zones = []
      document.addEventListener('dragstart', (event) => {
        const transfer = event.dataTransfer
        const id = transfer?.getData('${MIME}') ?? ''
        window.__dragStarts.push({ id, effectAllowed: transfer?.effectAllowed, types: [...(transfer?.types ?? [])] })
        for (const zone of window.__zones) zone.remove()
        window.__zones = []
        if (id === '') return
        const specs = [
          { target: 'composer', el: document.querySelector('[data-composer-card]') },
          { target: 'sidebar', el: document.querySelector('[data-dockkit-pane]') },
        ]
        for (const spec of specs) {
          const rect = spec.el.getBoundingClientRect()
          const zone = document.createElement('div')
          zone.dataset.testZone = spec.target
          Object.assign(zone.style, {
            position: 'fixed', left: rect.left + 'px', top: rect.top + 'px',
            width: rect.width + 'px', height: rect.height + 'px', zIndex: '100',
          })
          zone.addEventListener('dragover', (e) => { e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy' })
          zone.addEventListener('drop', (e) => {
            e.preventDefault(); e.stopPropagation(); e.dataTransfer.dropEffect = 'copy'
            window.__dropLog.push({ target: spec.target, id })
            zone.remove(); window.__zones = window.__zones.filter((item) => item !== zone)
          })
          document.body.append(zone)
          window.__zones.push(zone)
        }
      })
      document.addEventListener('dragend', () => {
        for (const zone of window.__zones) zone.remove()
        window.__zones = []
      })
      return {
        registered: registration.options.name,
        ids: [...document.querySelectorAll('.dsh-rs__row')].map((row) => row.dataset.sessionId),
      }
    })()`)
    assert.equal(state.registered, 'sidebar.footer.action')
    assert.deepEqual(state.ids, ['s-blank', 's-alpha', 's-beta', 's-current'])

    const startDrag = async (sessionId) => evaluate(`(async () => {
      const row = document.querySelector('.dsh-rs__row[data-session-id="${sessionId}"]')
      if (!row) throw new Error('missing row ${sessionId}')
      const rect = row.getBoundingClientRect()
      const transfer = new DataTransfer()
      window.__effectSets = []
      window.__dragTransfer = transfer
      window.__dragImageCalls = []
      window.__dragStarts = []
      const original = DataTransfer.prototype.setDragImage
      const effectDescriptor = Object.getOwnPropertyDescriptor(DataTransfer.prototype, 'effectAllowed')
      Object.defineProperty(DataTransfer.prototype, 'effectAllowed', {
        configurable: true,
        get() { return effectDescriptor.get.call(this) },
        set(value) { window.__effectSets.push(value); effectDescriptor.set.call(this, value) },
      })
      DataTransfer.prototype.setDragImage = function (element, x, y) {
        window.__dragImageCalls.push({ element, x, y })
      }
      let thrown = null
      try {
        row.querySelector('.dsh-rs__go').dispatchEvent(new DragEvent('dragstart', {
          bubbles: true, cancelable: true, dataTransfer: transfer,
          clientX: rect.left + 40, clientY: rect.top + 12,
        }))
      } catch (error) {
        thrown = String(error?.stack ?? error)
      } finally {
        DataTransfer.prototype.setDragImage = original
        Object.defineProperty(DataTransfer.prototype, 'effectAllowed', effectDescriptor)
      }
      await new Promise((resolve) => setTimeout(resolve, 20))
      const preview = document.querySelector('.dsh-rs__drag-preview')
      return {
        thrown,
        effectSets: window.__effectSets,
        draggable: row.getAttribute('draggable'),
        data: transfer.getData('${MIME}'),
        effectAllowed: transfer.effectAllowed,
        types: [...transfer.types],
        starts: window.__dragStarts,
        imageCalls: window.__dragImageCalls.map((call) => ({
          x: call.x, y: call.y, className: call.element.className,
          left: call.element.style.left, width: call.element.style.width, height: call.element.style.height,
        })),
        rowWidth: rect.width,
        rowHeight: rect.height,
        rowAlign: getComputedStyle(row).getPropertyValue('--dsh-rs-align'),
        preview: preview === null ? null : {
          className: preview.className,
          ariaHidden: preview.getAttribute('aria-hidden'),
          inert: preview.inert,
          left: preview.style.left,
          width: preview.style.width,
          height: preview.style.height,
          align: preview.style.getPropertyValue('--dsh-rs-align'),
          background: getComputedStyle(preview).backgroundColor,
          cloneHasSessionId: preview.querySelector('[data-session-id]') !== null,
          focusableControls: [...preview.querySelectorAll('button, a[href], input, select, textarea, [tabindex], [contenteditable]')]
            .filter((element) => element.tabIndex >= 0).length,
        },
        zones: [...document.querySelectorAll('[data-test-zone]')].map((zone) => zone.dataset.testZone),
      }
    })()`)

    const finishDrag = async (sessionId, target) => evaluate(`(async () => {
      const zone = document.querySelector('[data-test-zone="${target}"]')
      if (!zone) throw new Error('missing drop target ${target}')
      const transfer = window.__dragTransfer
      const rect = zone.getBoundingClientRect()
      const init = {
        bubbles: true, cancelable: true, dataTransfer: transfer,
        clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
      }
      zone.dispatchEvent(new DragEvent('dragover', init))
      zone.dispatchEvent(new DragEvent('drop', init))
      const row = document.querySelector('.dsh-rs__row[data-session-id="${sessionId}"]')
      row.dispatchEvent(new DragEvent('dragend', { bubbles: true, cancelable: true, dataTransfer: transfer }))
      await new Promise((resolve) => setTimeout(resolve, 20))
      return {
        drops: window.__dropLog,
        previews: document.querySelectorAll('.dsh-rs__drag-preview').length,
        zones: [...document.querySelectorAll('[data-test-zone]')].map((item) => item.dataset.testZone),
      }
    })()`)

    await t.test('dragging a recent session copies the official session payload once and previews the row cleanly', async () => {
      const first = await startDrag('s-alpha')
      assert.equal(first.thrown, null)
      assert.equal(first.draggable, 'true')
      assert.equal(first.data, 's-alpha')
      // 合成的 DataTransfer 在 Chrome 里读回 effectAllowed 总是 none（真实拖拽才会保留），
      // 所以这里断言 handler 确实写入了官方值 copy；读回的数据类型与 ID 则照常核对。
      assert.deepEqual(first.effectSets, ['copy'])
      assert.deepEqual(first.types, [MIME], 'the list does not reorder, so no text/plain payload is attached')
      assert.deepEqual(first.starts, [{ id: 's-alpha', effectAllowed: 'none', types: [MIME] }])
      assert.deepEqual(first.zones, ['composer', 'sidebar'], 'both built-in consumers see the drag')
      assert.equal(first.imageCalls.length, 1)
      assert.equal(first.imageCalls[0].x, 40)
      assert.ok(Math.abs(first.imageCalls[0].y - 12) <= 1, 'the drag image is offset by the pointer position inside the row')
      assert.equal(first.imageCalls[0].left, `${-first.rowWidth}px`)
      assert.equal(first.preview?.className, 'dsh-rs__drag-preview')
      assert.equal(first.preview?.ariaHidden, 'true')
      assert.equal(first.preview?.inert, true)
      assert.equal(first.preview?.left, `${-first.rowWidth}px`)
      assert.equal(first.preview?.width, `${first.rowWidth}px`)
      assert.equal(first.preview?.height, `${first.rowHeight}px`)
      assert.equal(first.preview?.align, first.rowAlign)
      assert.notEqual(first.preview?.background, 'rgba(0, 0, 0, 0)', 'the preview is backed by the sidebar fill')
      assert.equal(first.preview?.cloneHasSessionId, false)
      assert.equal(first.preview?.focusableControls, 0)
    })

    await t.test('dropping on the composer delivers the dragged session as a reference target', async () => {
      const result = await finishDrag('s-alpha', 'composer')
      assert.deepEqual(result.drops, [{ target: 'composer', id: 's-alpha' }])
      assert.equal(result.previews, 0, 'dragend clears the preview clone')
    })

    await t.test('dropping on the right sidebar delivers the dragged session as an aside target', async () => {
      const second = await startDrag('s-beta')
      assert.equal(second.thrown, null)
      assert.equal(second.data, 's-beta')
      assert.deepEqual(second.zones, ['composer', 'sidebar'])
      const result = await finishDrag('s-beta', 'sidebar')
      assert.deepEqual(result.drops, [
        { target: 'composer', id: 's-alpha' },
        { target: 'sidebar', id: 's-beta' },
      ])
      assert.equal(result.previews, 0)
    })

    const nativeDrag = async (sessionId, target) => {
      const points = await evaluate(`(() => {
        window.__dropLog = []
        window.__dragStarts = []
        const source = document.querySelector('.dsh-rs__row[data-session-id="${sessionId}"] .dsh-rs__go').getBoundingClientRect()
        const destination = (${JSON.stringify(target)} === 'composer'
          ? document.getElementById('composer')
          : document.querySelector('[data-dockkit-pane]')).getBoundingClientRect()
        return {
          sx: Math.round(source.left + source.width * 0.35), sy: Math.round(source.top + source.height / 2),
          ex: Math.round(destination.left + destination.width / 2), ey: Math.round(destination.top + destination.height / 2),
        }
      })()`)
      const pause = () => new Promise((resolve) => setTimeout(resolve, 25))
      await send('Input.dispatchMouseEvent', { type: 'mouseMoved', x: points.sx, y: points.sy })
      await send('Input.dispatchMouseEvent', { type: 'mousePressed', x: points.sx, y: points.sy, button: 'left', buttons: 1, clickCount: 1 })
      for (let step = 1; step <= 12; step++) {
        await send('Input.dispatchMouseEvent', {
          type: 'mouseMoved', button: 'left', buttons: 1,
          x: Math.round(points.sx + (points.ex - points.sx) * step / 12),
          y: Math.round(points.sy + (points.ey - points.sy) * step / 12),
        })
        await pause()
      }
      await send('Input.dispatchMouseEvent', { type: 'mouseReleased', x: points.ex, y: points.ey, button: 'left', buttons: 0, clickCount: 1 })
      await pause()
      return evaluate(`({
        starts: window.__dragStarts,
        drops: window.__dropLog,
        previews: document.querySelectorAll('.dsh-rs__drag-preview').length,
        zones: [...document.querySelectorAll('[data-test-zone]')].map((zone) => zone.dataset.testZone),
      })`)
    }

    await t.test('native pointer drag over the sidebar opens an aside drop target', async () => {
      const result = await nativeDrag('s-alpha', 'sidebar')
      assert.deepEqual(result, { starts: [{ id: 's-alpha', effectAllowed: 'copy', types: [MIME] }], drops: [{ target: 'sidebar', id: 's-alpha' }], previews: 0, zones: [] })
    })

    await t.test('native pointer drag over the composer lands on the reference target', async () => {
      const result = await nativeDrag('s-beta', 'composer')
      assert.deepEqual(result, { starts: [{ id: 's-beta', effectAllowed: 'copy', types: [MIME] }], drops: [{ target: 'composer', id: 's-beta' }], previews: 0, zones: [] })
    })

    await t.test('blank rows keep the workspace-list rule and cannot start a session drag', async () => {
      const blank = await startDrag('s-blank')
      assert.equal(blank.thrown, null)
      assert.equal(blank.draggable, 'false')
      assert.equal(blank.data, '')
      assert.deepEqual(blank.effectSets, [], 'the blank row must not write a drag payload')
      assert.deepEqual(blank.starts, [{ id: '', effectAllowed: 'none', types: [] }])
      assert.deepEqual(blank.zones, [], 'no drop target appears for a blank row')
      assert.equal(blank.preview, null)
      assert.equal(blank.imageCalls.length, 0)
    })

    await evaluate(`(async () => {
      window.__testRoot.unmount()
      for (const dispose of window.__disposers) dispose()
    })()`)
  } finally {
    socket?.close()
    chrome.kill()
    await exited
    rmSync(profile, { recursive: true, force: true })
  }
})
