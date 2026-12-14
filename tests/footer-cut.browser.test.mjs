import { test } from 'node:test'
import assert from 'node:assert/strict'
import { existsSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawn } from 'node:child_process'
import net from 'node:net'
import vm from 'node:vm'
import ts from 'typescript'

// Run with: node --test tests/footer-cut.browser.test.mjs
// CHROME_PATH can point to a Chromium executable on any platform.
const chromePath = process.env.CHROME_PATH ?? [
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/usr/bin/google-chrome', '/usr/bin/chromium', '/usr/bin/chromium-browser',
].find(existsSync)

// 滚动场景里行位置来自滚动条与子像素排版的组合，只有 macOS（插件的验证目标）能给出与
// mask 完全一致的像素结果；其他平台只跑几何断言，跳过这几张截图的逐像素比对。
const pixelExact = process.platform === 'darwin'

test('footer content shares the sidebar material while covered by the float', { timeout: 30_000 }, async (t) => {
  assert.ok(chromePath, 'Set CHROME_PATH to a Chromium executable')
  const source = readFileSync(new URL('../src/client/index.ts', import.meta.url), 'utf8')
  const ast = ts.createSourceFile('index.ts', source, ts.ScriptTarget.Latest, true)
  const controller = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'createFooterCut')
  assert.ok(controller, 'createFooterCut must clip footer content behind the float')
  const watcher = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === 'watchFooterCut')
  assert.ok(watcher, 'watchFooterCut must follow real transitions and restore styles on cleanup')
  const geometryHelpers = ['observeSidebarSize', 'watchSidebarScroll', 'measure', 'sameGeometry', 'setRegionCut', 'unmaskRegion'].map((name) => {
    const node = ast.statements.find((node) => ts.isFunctionDeclaration(node) && node.name?.text === name)
    assert.ok(node, `${name} must keep workspace clipping aligned`)
    return node.getText(ast)
  })
  const code = ts.transpileModule([controller.getText(ast), watcher.getText(ast), ...geometryHelpers].join('\n'), { compilerOptions: { target: ts.ScriptTarget.ES2023 } }).outputText
  const vars = {}
  for (const name of ['ANCHOR_TRIGGER', 'CLIP_BOTTOM_FADE', 'ANCHOR_COL', 'CLIP_HEADROOM', 'SLIDE_EASE', 'SLIDE_OVERSHOOT']) {
    vars[name] = vm.runInNewContext(source.match(new RegExp('const ' + name + ' = ([^\\n]+)'))[1])
  }
  const css = vm.runInNewContext(source.match(/const PANEL_CSS = (`[\s\S]*?`)/)[1], vars)
  const port = await new Promise((resolve) => {
    const server = net.createServer()
    server.listen(0, '127.0.0.1', () => {
      const port = server.address().port
      server.close(() => resolve(port))
    })
  })
  const profile = mkdtempSync(join(tmpdir(), 'dsh-footer-test-'))
  // `--disable-dev-shm-usage` keeps the renderer alive on runners with a small /dev/shm;
  // the first-run flags skip profile setup work that delays the debugging endpoint.
  const chrome = spawn(chromePath, ['--headless=new', '--no-sandbox', '--disable-gpu',
    '--disable-dev-shm-usage', '--no-first-run', '--no-default-browser-check',
    `--user-data-dir=${profile}`, `--remote-debugging-port=${port}`, 'about:blank'], { stdio: 'ignore' })
  const exited = new Promise((resolve) => chrome.once('exit', resolve))
  let socket
  try {
    let tabs
    // A cold CI runner can need tens of seconds before the HTTP endpoint answers.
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
    const screenshot = async () => {
      await evaluate('new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve)))')
      const result = await send('Page.captureScreenshot', { format: 'png' })
      return Buffer.from(result.data, 'base64')
    }
    await send('Emulation.setDeviceMetricsOverride', { width: 400, height: 480, deviceScaleFactor: 1, mobile: false })
    const html = `<style>${css}
      html { background:#d6d6d9; --dsw-specific-sidebar-fill:#f7f8fa }
      body { margin:0 }
      .host_footerActions { position:absolute; left:0; top:100px; width:300px; display:block!important }
      .above { height:50px; background:#e43 }
      .covered { height:75px; background:#38c }
      .lower { background:#d95 }
      .below { height:70px; background:#3a5 }
      .dsh-rs__trigger { background:#cab; border:0; border-radius:0 }
      .dsh-rs__float-clip { top:150px; left:0; width:300px; height:150px; mask-image:none }
      .dsh-rs__float { top:0; height:150px; border:0; border-radius:0; padding:0; box-shadow:none; transition:none!important }
    </style><div class="host_footerActions"><div class="above"></div>
      <div class="covered upper"></div><div class="covered lower"></div>
      <button class="dsh-rs__trigger">最近会话</button><div class="below"></div></div>
    <div class="dsh-rs__float-clip"><div class="dsh-rs__float" data-surface="none"></div></div>`
    await evaluate(`document.write(${JSON.stringify(html)}); document.documentElement.dataset.platform='darwin'`)
    await evaluate(`const FOOTER_ACTIONS_SEL='[class*="footerActions"]'; const EXIT_SLACK_MS=80;
      const SIDEBAR_SEL='[class*="_sidebarCol"]',REGION_SEL='[class*="_regionArea"]',MIN_HEIGHT=120,TOP_KEEP=24,SLIDE_EASE='linear'; ${code};
      window.cut=createFooterCut(); window.trigger=document.querySelector('.dsh-rs__trigger');
      window.clip=document.querySelector('.dsh-rs__float-clip'); window.float=document.querySelector('.dsh-rs__float');
      window.sync=()=>cut.sync(trigger,clip,float); window.footer=trigger.closest(FOOTER_ACTIONS_SEL)`)

    await t.test('covered plugins stop painting; uncovered plugins and the trigger remain visible', async () => {
      const before = await evaluate('JSON.stringify([footer.getBoundingClientRect(),trigger.getBoundingClientRect()])')
      await evaluate('sync()')
      assert.equal(await evaluate('JSON.stringify([footer.getBoundingClientRect(),trigger.getBoundingClientRect()])'), before)
      const masked = await screenshot()
      await evaluate(`document.querySelectorAll('.covered').forEach(e=>e.style.visibility='hidden')`)
      assert.deepEqual(await screenshot(), masked, 'covered pixels must already be absent')
      await evaluate(`document.querySelectorAll('.covered').forEach(e=>e.style.visibility='')`)
      for (const selector of ['.above', '.below', '.dsh-rs__trigger']) {
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).style.visibility='hidden'`)
        assert.notDeepEqual(await screenshot(), masked, `${selector} must remain visible`)
        await evaluate(`document.querySelector(${JSON.stringify(selector)}).style.visibility=''`)
      }
      assert.equal(await evaluate(`document.elementFromPoint(100,315)===trigger`), true)
    })

    await t.test('a moving float clips only its currently visible overlap', async () => {
      await evaluate(`float.style.transform='translateY(75px)';sync()`)
      const moving = await screenshot()
      await evaluate(`document.querySelector('.lower').style.visibility='hidden'`)
      assert.deepEqual(await screenshot(), moving)
      await evaluate(`document.querySelector('.lower').style.visibility='';document.querySelector('.upper').style.visibility='hidden'`)
      assert.notDeepEqual(await screenshot(), moving)
      await evaluate(`document.querySelector('.upper').style.visibility='';float.style.transform='';sync()`)
    })

    await t.test('resizing the float and inserting a plugin update the covered interval', async () => {
      await evaluate(`clip.style.top='225px';clip.style.height='75px';float.style.height='75px';sync()`)
      const resized = await screenshot()
      await evaluate(`document.querySelector('.lower').style.visibility='hidden'`)
      assert.deepEqual(await screenshot(), resized)
      await evaluate(`document.querySelector('.lower').style.visibility='';document.querySelector('.upper').style.visibility='hidden'`)
      assert.notDeepEqual(await screenshot(), resized)
      await evaluate(`document.querySelector('.upper').style.visibility='';clip.style.height='150px';float.style.height='150px';
        window.added=document.createElement('div');added.style.height='75px';added.style.background='#837';footer.prepend(added);sync()`)
      const inserted = await screenshot()
      await evaluate(`document.querySelectorAll('.covered').forEach(e=>e.style.visibility='hidden')`)
      assert.deepEqual(await screenshot(), inserted)
      assert.equal(await evaluate('document.elementFromPoint(100,390)===trigger'), true)
      await evaluate(`document.querySelectorAll('.covered').forEach(e=>e.style.visibility='');added.remove();clip.style.top='150px';sync()`)
    })

    await t.test('normal surfaces remain transparent on every platform; fallback keeps its background', async () => {
      for (const platform of ['darwin', 'win32', 'linux', '']) {
        await evaluate(`document.documentElement.dataset.platform=${JSON.stringify(platform)}`)
        assert.equal(await evaluate('getComputedStyle(float).backgroundColor'), 'rgba(0, 0, 0, 0)')
      }
      await evaluate(`float.dataset.surface='fill'`)
      assert.notEqual(await evaluate('getComputedStyle(float).backgroundColor'), 'rgba(0, 0, 0, 0)')
      await evaluate(`float.dataset.surface='none'`)
    })

    await t.test('real transitions, settled resize observation and cleanup keep the mask in sync', async () => {
      await evaluate(`cut.reset();float.style.setProperty('transition','transform 160ms linear','important');float.style.transform='translateY(150px)'`)
      await screenshot()
      await evaluate(`window.stop=watchFooterCut(trigger,clip,float,{inMs:160,outMs:160});float.style.transform='translateY(0px)'`)
      await evaluate(`new Promise(resolve=>requestAnimationFrame(()=>{const animation=float.getAnimations()[0];
        if(!animation)throw new Error('Expected a real transform transition');animation.pause();animation.currentTime=80;resolve()}))`)
      const moving = await screenshot()
      await evaluate(`document.querySelector('.lower').style.visibility='hidden'`)
      assert.deepEqual(await screenshot(), moving, 'the watcher must hide the covered half mid-transition')
      await evaluate(`document.querySelector('.lower').style.visibility='';document.querySelector('.upper').style.visibility='hidden'`)
      assert.notDeepEqual(await screenshot(), moving, 'the exposed half must stay visible mid-transition')
      await evaluate(`document.querySelector('.upper').style.visibility='';float.getAnimations().forEach(a=>a.finish());stop();
        float.style.setProperty('transition','none','important');window.stop=watchFooterCut(trigger,clip,float,{inMs:0,outMs:0})`)
      await new Promise((resolve) => setTimeout(resolve, 200))
      await evaluate(`clip.style.top='225px';clip.style.height='75px';float.style.height='75px'`)
      const resized = await screenshot()
      await evaluate(`document.querySelector('.lower').style.visibility='hidden'`)
      assert.deepEqual(await screenshot(), resized, 'ResizeObserver must keep working after animation tracking stops')
      await evaluate(`document.querySelector('.lower').style.visibility='';stop()`)
      assert.equal(await evaluate('footer.style.maskImage'), '')
      await evaluate(`clip.style.top='150px';clip.style.height='150px';float.style.height='150px';sync()`)
    })

    await t.test('close, reparent and missing targets restore the previous mask styles and priorities', async () => {
      await evaluate(`cut.reset();footer.style.setProperty('mask-image','linear-gradient(red, blue)','important');footer.style.maskSize='80% 90%'`)
      const original = await evaluate('footer.getAttribute("style")')
      await evaluate('sync();cut.reset();cut.reset()')
      assert.equal(await evaluate('footer.getAttribute("style")'), original)
      await evaluate(`sync();float.style.transform='translateY(300px)';sync()`)
      assert.equal(await evaluate('footer.getAttribute("style")'), original)
      await evaluate(`float.style.transform='translateX(400px)';sync()`)
      assert.equal(await evaluate('footer.getAttribute("style")'), original)
      await evaluate(`float.style.transform='';sync();window.oldFooter=footer;window.nextFooter=document.createElement('div');nextFooter.className='host_footerActions';nextFooter.innerHTML=footer.innerHTML;footer.replaceWith(nextFooter);footer=nextFooter;trigger=footer.querySelector('button');sync()`)
      assert.equal(await evaluate('oldFooter.getAttribute("style")'), original)
      await evaluate('cut.sync(null,clip,float)')
      assert.equal(await evaluate('footer.style.maskImage'), '')
    })

    await t.test('outer sidebar scrolling updates the cut without a resize', async () => {
      await evaluate(`document.body.innerHTML=\`<div class="host_sidebarCol" style="position:absolute;left:0;top:0;width:300px;height:430px">
        <div id="outer-scroll" style="height:350px;overflow:auto;scrollbar-width:none">
          <div style="height:150px"></div><div class="host_regionArea" style="height:500px">
            <div id="inner-scroll" style="height:500px;overflow:auto;scrollbar-width:none">\`+
              Array.from({length:40},(_,i)=>'<div class="source-row" style="height:25px;line-height:25px;background:#d95">Workspace '+i+'</div>').join('')+\`
            </div></div></div><button class="dsh-rs__trigger" style="position:absolute;top:350px">最近会话</button></div>
          <div class="dsh-rs__float-clip" style="top:200px"><div class="dsh-rs__float" data-surface="none"></div></div>\`;
        trigger=document.querySelector('.dsh-rs__trigger');float=document.querySelector('.dsh-rs__float');
        window.region=document.querySelector(REGION_SEL);window.outerScroll=document.querySelector('#outer-scroll');
        outerScroll.scrollTop=100;window.geometry=null;window.geometrySyncs=0;window.resizeCallbacks=0;
        window.syncGeometry=()=>{geometrySyncs++;const next=measure(trigger);if(sameGeometry(geometry,next,true))return;
          geometry=next;setRegionCut(window.innerHeight-next.bottom-150-next.regionTop,false,false,{inMs:0,outMs:0})};
        syncGeometry();window.resizeObserver=new ResizeObserver(()=>resizeCallbacks++);resizeObserver.observe(region);
        window.stopSidebarScroll=watchSidebarScroll(trigger,syncGeometry)`)
      await screenshot()
      await evaluate('geometrySyncs=0;resizeCallbacks=0;outerScroll.scrollTop=50')
      const masked = await screenshot()
      assert.equal(await evaluate('region.getBoundingClientRect().height'), 500)
      assert.equal(await evaluate('resizeCallbacks'), 0)
      assert.equal(await evaluate('geometrySyncs'), 1, 'a captured nested scroll must schedule one geometry update')
      assert.equal(await evaluate(`region.getBoundingClientRect().top+parseFloat(region.style.maskSize.split(' ')[1])`), 200)
      await evaluate(`window.covered=[...document.querySelectorAll('.source-row')].filter(e=>{
        const r=e.getBoundingClientRect(),p=float.getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom});
        covered.forEach(e=>e.style.visibility='hidden')`)
      if (pixelExact) {
        assert.deepEqual(await screenshot(), masked, 'workspace rows behind the transparent float must stay absent after scrolling')
      }
      await evaluate(`covered.forEach(e=>e.style.visibility='')`)
    })

    await t.test('inner scrolling keeps clipping aligned and portal scrolling does not remeasure the sidebar', async () => {
      await evaluate(`geometrySyncs=0;document.querySelector('#inner-scroll').scrollTop=50`)
      const masked = await screenshot()
      assert.equal(await evaluate('geometrySyncs'), 1)
      assert.equal(await evaluate('geometry.regionTop'), 100)
      await evaluate(`window.covered=[...document.querySelectorAll('.source-row')].filter(e=>{
        const r=e.getBoundingClientRect(),p=float.getBoundingClientRect();return r.top>=p.top&&r.bottom<=p.bottom});
        covered.forEach(e=>e.style.visibility='hidden')`)
      if (pixelExact) assert.deepEqual(await screenshot(), masked)
      await evaluate(`covered.forEach(e=>e.style.visibility='');geometrySyncs=0;float.dispatchEvent(new Event('scroll'))`)
      await screenshot()
      assert.equal(await evaluate('geometrySyncs'), 0)
    })

    await t.test('scroll bursts share one frame and cleanup cancels pending updates', async () => {
      await evaluate(`geometrySyncs=0;for(let i=0;i<5;i++)outerScroll.dispatchEvent(new Event('scroll'))`)
      await screenshot()
      assert.equal(await evaluate('geometrySyncs'), 1)
      await evaluate(`geometrySyncs=0;outerScroll.dispatchEvent(new Event('scroll'));stopSidebarScroll();unmaskRegion()`)
      await screenshot()
      assert.equal(await evaluate('geometrySyncs'), 0)
      assert.equal(await evaluate('region.style.maskImage'), '')
      await evaluate(`outerScroll.scrollTop=0`)
      await screenshot()
      assert.equal(await evaluate('geometrySyncs'), 0, 'cleanup must also remove the capture listener')
      await evaluate('resizeObserver.disconnect()')
    })

    await t.test('account notifications reserve space, stay clickable and release space on dismissal', async () => {
      // DSH nests its zero-height notification row in settings, outside footerActions.
      // Keep regionArea at a constant height so only the whole footer reports a resize.
      await evaluate(`document.body.innerHTML=\`<style>
        .test_sidebarCol { width:300px;height:480px;display:flex;flex-direction:column }
        .viewport { flex:1;min-height:0;overflow:hidden }
        .test_regionArea { height:500px }
        .test_footArea { flex:none;display:flex;flex-direction:column }
        .test_footerActions { display:flex }
        .test_noticeRow { position:relative;height:0 }
        .test_notice { position:absolute;inset-inline:0;bottom:0;z-index:1 }
        .stack { position:relative }
        .test_card[data-front="false"] { position:absolute;inset:0;transform:translateY(-4px) }
        .test_card { position:relative;height:128px;background:#444 }
        .test_card button { position:absolute;right:6px;top:6px }
      </style><div class="test_sidebarCol">
        <div class="viewport"><div class="test_regionArea"></div></div>
        <div class="test_footArea">
          <div class="test_footerActions"><button class="dsh-rs__trigger">最近会话</button></div>
          <div class="test_settingsArea"><div class="test_noticeRow"><div class="test_notice">
            <div class="stack"></div></div></div><div style="height:50px">账号</div></div>
        </div></div>
        <div class="dsh-rs__float-clip" style="top:auto"><div class="dsh-rs__float" data-surface="none"></div></div>\`;
        trigger=document.querySelector('.dsh-rs__trigger');clip=document.querySelector('.dsh-rs__float-clip');
        float=clip.firstElementChild;window.stack=document.querySelector('.stack');
        window.updatePanel=()=>{
          const g=measure(trigger),h=Math.min(268,g.maxHeight);
          clip.style.bottom=g.bottom+'px';clip.style.height=float.style.height=h+'px';
          setRegionCut(innerHeight-g.bottom-h-g.regionTop,false,false,{inMs:0,outMs:0})
        };
        window.panelBounds=()=>[trigger.getBoundingClientRect().top,float.getBoundingClientRect().bottom,
          float.getBoundingClientRect().height,parseFloat(document.querySelector(REGION_SEL).style.maskSize.split(' ')[1])];
        updatePanel();window.sizeObserver=observeSidebarSize(trigger,updatePanel)`)
      await screenshot()
      const initial = await evaluate('panelBounds()')
      assert.deepEqual(initial, [400, 400, 268, 132])
      await evaluate(`stack.innerHTML='<aside class="test_card" data-front="true"><button>×</button>模型已更新</aside>';
        window.card=stack.firstElementChild;card.firstElementChild.onclick=()=>card.remove()`)
      await screenshot()
      assert.deepEqual(await evaluate('panelBounds()'), [272, 272, 268, 4])
      assert.equal(await evaluate('card.getBoundingClientRect().top>=trigger.getBoundingClientRect().bottom'), true)
      await evaluate(`window.backCard=document.createElement('aside');backCard.className='test_card';
        backCard.dataset.front='false';stack.append(backCard)`)
      await screenshot()
      assert.equal(await evaluate('backCard.getBoundingClientRect().top>=trigger.getBoundingClientRect().bottom'), true)
      await evaluate(`backCard.remove();trigger.className='dsh-rs__titlebar';card.style.height='180px'`)
      await screenshot()
      assert.deepEqual(await evaluate('panelBounds()'), [220, 220, 220, 0])
      const point = await evaluate(`(()=>{const r=card.firstElementChild.getBoundingClientRect();
        return {x:r.left+r.width/2,y:r.top+r.height/2}})()`)
      for (const type of ['mousePressed', 'mouseReleased']) {
        await send('Input.dispatchMouseEvent', { type, ...point, button: 'left', clickCount: 1 })
      }
      await screenshot()
      assert.equal(await evaluate('stack.childElementCount'), 0, 'the close button must receive clicks')
      assert.deepEqual(await evaluate('panelBounds()'), initial)
      await evaluate('sizeObserver.disconnect();stack.append(card);trigger.remove()')
      assert.equal(await evaluate('document.querySelector(".test_noticeRow").offsetHeight'), 0, 'restore host behavior without our entry')
    })
  } finally {
    socket?.close()
    chrome.kill()
    await exited
    rmSync(profile, { recursive: true, force: true })
  }
})
