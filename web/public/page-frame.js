// What a Workspace page's frame loads first (/w/:file/:name/frame, src/workspace-items.ts puts these lines in it): a few lines, under the page's own policy, that write
// the page as its words come. The app asks for them in parts (web/src/page-arrival.ts), because its web view is given a
// file only when its last byte is there, and a browser starts one again from nothing after a break. The frame can reach
// nothing by itself, with these lines as without them: it is handed words, and it writes them down.
//
// They stay for what a page cannot do for itself: a picture or film of its own (page-parts.ts) that a break took is asked
// for again, and where the web view cannot play a film from the hub, the app hands it over whole.

// It is told: { words } the next of the page, { end } that was all, { hand } films are handed over (this web view cannot play
// them from their address), { again } the hub is back, { film, file } one that was asked for, or no file: it is not coming.
// Before the first words: { place } where he left the page, if he did. Later: { asked } the page asked the app for
// something, { sent } that went to its agent, { answers } the app keeps what is picked here in another way. It says { place } as
// that changes, and { busy } while he types or a film plays; and to the window, { vocorum: 'own' } as he first presses something.

(() => {
  const base = location.pathname.replace(/frame$/, '')
  const partOf = (address) => {
    const at = address ? new URL(address, location.href) : null
    const n = at?.origin === new URL(location.href).origin && at.pathname.startsWith(base) ? at.pathname.slice(base.length) : ''
    return /^\d+$/.test(n) ? n : null
  }
  const PUT_BY = 'data-film-src'
  const LETTERS_MS = 800
  const BACK_WAITS_MS = 1500
  addEventListener('message', (e) => {
    const port = e.ports[0]
    if (e.source !== parent || !port) return
    let begun = false
    const lost = new Map()

    const again = (el) => {
      if (el instanceof HTMLImageElement) el.src = el.src
      else if (el instanceof HTMLMediaElement) {
        const { at, played } = lost.get(el)
        el.addEventListener('loadedmetadata', () => { el.currentTime = at }, { once: true })
        el.load()
        if (played) el.play().catch(() => {})
      }
    }
    // It is still the same one, and not here.
    const broken = (el) => partOf(el.currentSrc || el.src) === lost.get(el)?.from && (el instanceof HTMLImageElement ? !el.naturalWidth : !!el.error)
    // The page's own hearing of it comes after, and only when it is not coming.
    const failed = (e) => {
      const el = e.target
      if (!(el instanceof HTMLImageElement || el instanceof HTMLMediaElement) || !partOf(el.currentSrc || el.src)) return
      // Where it stood and whether it played is read now: a browser stops a film that broke right after this.
      const from = partOf(el.currentSrc || el.src), last = lost.get(el)
      const was = last?.from === from ? last : null, at = el.currentTime ?? 0
      const tries = was && at <= was.at + 1 ? was.tries : 0
      lost.set(el, { from, tries: tries + 1, at: at || was?.at || 0, played: el.paused === false })
      if (tries < 6) setTimeout(() => broken(el) && again(el), 500 * 2 ** tries)
    }

    // A step a frame takes in the history is one of the whole app: his next Back went to where the page had been, not to what
    // was before it. So the page keeps its steps here, under the names a browser has for them, and its first is the end of them.
    const ownSteps = () => {
      const { replaceState } = History.prototype
      const put = (state, url) => (replaceState.call(history, state, '', url), { state, url: location.href })
      const steps = [{ state: null, url: location.href }]
      let at = 0
      const add = (step) => steps.splice(++at, steps.length, step)
      const leave = () => Object.assign(steps[at], { x: scrollX, y: scrollY })
      history.pushState = (state, _, url) => { leave(); add(put(state, url)) }
      history.replaceState = (state, _, url) => { steps[at] = put(state, url) }
      history.go = (by) => {
        if (!Number(by)) return location.reload()
        setTimeout(() => {
          const to = steps[at + Math.trunc(by)], from = location.href
          if (!to) return
          leave()
          at = steps.indexOf(to)
          put(to.state, to.url)
          dispatchEvent(new PopStateEvent('popstate', { state: to.state }))
          if (from.split('#')[1] !== to.url.split('#')[1]) dispatchEvent(new HashChangeEvent('hashchange', { oldURL: from, newURL: to.url }))
          scrollTo({ left: to.x ?? 0, top: to.y ?? 0, behavior: 'instant' })
        })
      }
      history.back = () => history.go(-1)
      history.forward = () => history.go(1)

      const here = (url) => url.split('#')[0] === location.href.split('#')[0]
      addEventListener('click', (e) => {
        const link = e.composedPath().find((el) => el instanceof HTMLAnchorElement || el instanceof HTMLAreaElement)
        if (!link?.href || e.defaultPrevented || e.button || e.ctrlKey || e.metaKey || e.shiftKey || e.altKey || link.hasAttribute('download')) return
        if (link.href.includes('#') && here(link.href) && /^(_self)?$/i.test(link.target)) {
          e.preventDefault()
          if (link.href === location.href) return location.replace(link.href)
          leave()
          location.replace(link.href)
          add({ state: null, url: location.href })
        } else if (/^https?:/.test(link.href)) {
          // No page but this one is shown here: the app asks him whether to open it.
          e.preventDefault()
          parent.postMessage({ jsonrpc: '2.0', id: 'link', method: 'ui/open-link', params: { url: link.href } }, '*')
        }
      })

      // `location.hash = …` is the one way a browser lets nobody change: that step is the app's too, and is only followed.
      addEventListener('hashchange', (e) => {
        const url = location.href
        if (!e.isTrusted || url === steps[at].url) return
        if (steps[at - 1]?.url === url) at--
        else add({ state: null, url })
      }, true)
    }

    // Where he is in the page, for the app to keep: a page has no storage. How far he scrolled, by the words at the top of the
    // view, so that it holds in another width and in the next version; and what he did in it, step by step: what he typed and
    // chose, and each press that changed the page. Done again in their order when he comes back, they open the same fold, tab
    // and filter, whoever wrote the page. A page reaches nothing but the app, and the app takes no request from it until he
    // presses something himself: what it asks for before that, he asked for long ago.
    const NEVER = /pass|pwd|(^|[^a-z])(pw|pin|api)([^a-z]|$)|secret|token|otp|one-time|kennwort|geheim|wachtwoord|contrase|senha|parola|hasło|парол|密码|密碼|パスワード|暗証|비밀번호|cc-|card|cvc|cvv|iban|security|seed|phrase|mnemonic|recovery|private|key(?!word|board)|code/i
    /** A key of a keypad: `4`, `2 ABC`, one letter. */
    const KEY = /^([\p{L}\p{N}]|\d\s*[A-Z]{1,4})$/u
    const MOST_STEPS = 60, SAYS = 40, BACK_MS = 1500, HOLD_MS = 600
    const BLOCKS = 'h1,h2,h3,h4,h5,h6,p,li,tr,dt,dd,figure,pre,img,section,article,[id]'
    const keepsPlace = (was) => {
      let steps = was?.steps ?? [], films = was?.films ?? [], at = was?.at ?? null, answers = false, returns = !!was, own = !steps.length, settle = null, timer = 0, said = JSON.stringify(was), busy = false, wide = innerWidth
      const scrolled = new Set(), hidden = new WeakSet(), hiddenWays = new Set()
      const isField = (el) => el instanceof HTMLInputElement || el instanceof HTMLTextAreaElement || el instanceof HTMLSelectElement
      const ticks = (el) => el.type === 'checkbox' || el.type === 'radio'
      const value = (el) => ticks(el) ? el.checked : el.multiple ? [...el.options].map((o) => o.selected) : el.value
      const isPress = (el) => ['button', 'submit', 'reset', 'image'].includes(el.type)
      const words = (el) => (el.textContent ?? '').trim().slice(0, SAYS)
      const wayTo = (el) => {
        const way = []
        for (; el.parentElement; el = el.parentElement) {
          const id = el.id && `#${CSS.escape(el.id)}`
          if (id && document.querySelectorAll(id).length === 1) { way.unshift(id); break }
          way.unshift(`${el.localName}:nth-child(${[...el.parentElement.children].indexOf(el) + 1})`)
        }
        return way.join('>') || ':root'
      }
      // All that says what a field is for: its own names, its words, and what stands right before it.
      const saysOf = (el) => [
        el.name, el.id, el.autocomplete, el.placeholder, el.title, el.getAttribute('aria-label'),
        ...[...el.labels ?? []].map((l) => l.textContent),
        ...`${el.getAttribute('aria-labelledby') ?? ''} ${el.getAttribute('aria-describedby') ?? ''}`.split(' ').map((id) => id && document.getElementById(id)?.textContent),
        el.previousSibling?.textContent?.slice(-SAYS), el.previousElementSibling?.textContent?.slice(-SAYS),
      ].join(' ').replace(/([a-z])([A-Z])/g, '$1 $2')
      // A box for one sign, or a few figures, is one for a code, whatever it is called.
      const forCode = (el) => el.maxLength === 1 || (el.inputMode === 'numeric' && el.maxLength >= 4 && el.maxLength <= 8)
      const hide = (el) => { hidden.add(el); hiddenWays.add(wayTo(el)) }
      // One that was a password once stays one, also while the page shows what is typed in it.
      const passwords = () => { for (const el of document.querySelectorAll('[type="password" i]')) hide(el) }
      const hides = (el) => {
        if (hidden.has(el) || hiddenWays.has(wayTo(el))) return true
        if (!['password', 'file', 'hidden'].includes(el.type) && !forCode(el) && !NEVER.test(saysOf(el)) && !/disc|circle|square/.test(getComputedStyle(el).webkitTextSecurity ?? '')) return false
        hide(el)
        return true
      }
      // A key, and whatever else stands on the same pad: what he pressed there can be a code.
      const faceOf = (el) => (el.textContent || el.value || el.getAttribute('aria-label') || '').trim()
      const onPad = (el) => {
        const key = el.closest('button, [role="button"], input, a, td, li') ?? el
        if (KEY.test(faceOf(key)) || KEY.test(faceOf(el))) return true
        let pad = key
        for (let up = 0; up < 3 && pad.parentElement && pad.parentElement !== document.body; up++) pad = pad.parentElement
        const figures = new Set([...pad.querySelectorAll(':not(td, th)')].filter((one) => !one.childElementCount && KEY.test(faceOf(one))).map((one) => parseInt(faceOf(one))))
        return [1, 2, 3, 4, 5, 6, 7, 8, 9].every((n) => figures.has(n))
      }
      const find = (way) => { try { return document.querySelector(way) } catch { return null } }

      // The block that begins nearest to the top of the view. Not one that stays there whatever he scrolls.
      const stays = (el) => { for (; el; el = el.parentElement) if (/fixed|sticky/.test(getComputedStyle(el).position)) return true; return false }
      const topBlock = () => {
        let best = null, near = Infinity
        for (const el of document.querySelectorAll(BLOCKS)) {
          const { top, height } = el.getBoundingClientRect()
          if (height && Math.abs(top) < near && !stays(el)) { best = el; near = Math.abs(top) }
        }
        return best
      }
      const look = () => {
        const inner = [...scrolled].filter((el) => el.isConnected && (el.scrollTop || el.scrollLeft)).map((el) => [wayTo(el), el.scrollLeft, el.scrollTop])
        const el = scrollY > 0 ? topBlock() : null
        at = scrollY > 0 || scrollX > 0 || inner.length ? { x: scrollX, y: scrollY, inner, ...(el && { way: wayTo(el), words: words(el), by: -el.getBoundingClientRect().top }) } : null
      }
      const covers = () => {
        if (document.querySelector('dialog[open], [aria-modal="true"]')) return true
        for (let el = document.elementFromPoint(innerWidth / 2, innerHeight / 2); el; el = el.parentElement) {
          if (getComputedStyle(el).position === 'fixed') { const r = el.getBoundingClientRect(); return r.width * r.height > innerWidth * innerHeight * 0.8 }
        }
        return false
      }
      const tell = () => {
        timer = 0
        if (returns) return
        look()
        // More than he can have in mind: only where he is, and what he typed.
        const kept = answers ? [] : steps.length > MOST_STEPS ? steps.filter(([, how]) => how !== 'press').slice(-MOST_STEPS) : steps
        const place = at || kept.length || films.length || location.hash ? { hash: location.hash, at, steps: kept, films } : null
        const says = JSON.stringify(place)
        if (says === said) return
        said = says
        port.postMessage({ place })
      }
      const save = (ms = 50) => { clearTimeout(timer); timer = setTimeout(tell, ms) }

      // Over the page's own road to the app, so that it is there before what he asks for with it.
      for (const type of ['pointerdown', 'keydown', 'click', 'change']) addEventListener(type, (e) => {
        if (!e.isTrusted) return
        passwords()
        // What the last press did is seen before this one does more.
        settle?.()
        if (own) return
        own = true
        parent.postMessage({ vocorum: 'own' }, '*')
      }, true)
      addEventListener('focusin', passwords, true)
      addEventListener('scroll', (e) => { if (returns) return; if (e.target instanceof Element) scrolled.add(e.target); save(120) }, { capture: true, passive: true })
      // What he types and chooses. Said by the element as it stands, so a page that writes into its own fields is no matter.
      const changed = (e) => {
        const el = e.target
        if (returns || !e.isTrusted || !isField(el) || isPress(el) || hides(el)) return
        const way = wayTo(el), last = steps.at(-1)
        if (last?.[0] === way && last[1] !== 'press') steps.pop()
        steps.push([way, `${el.type}/${el.name}`, value(el)])
        save()
      }
      addEventListener('input', changed, true)
      addEventListener('change', changed, true)
      let covered = false, press = null
      addEventListener('click', (e) => {
        const el = e.target
        if (returns || !e.isTrusted || !(el instanceof Element) || el.shadowRoot || el.closest('a[href], option, audio, video') || isField(el) && !isPress(el)) return
        // A press on a field's own words is the field's.
        const label = el.closest('label')
        if (label?.control && !el.closest('button') || onPad(el)) return
        const now = press = { step: [wayTo(el), 'press', words(el)], asked: false }, before = covered
        let changed = false
        const changes = new MutationObserver(() => { changed = true })
        changes.observe(document, { childList: true, subtree: true, attributes: true, characterData: true })
        const judge = () => {
          clearTimeout(timer)
          settle = null
          changed ||= changes.takeRecords().length > 0
          changes.disconnect()
          covered = covers()
          // What lies over the page is put away by a key or a finger as well, so it is not opened again.
          if (!changed || now.asked || before || covered) return
          steps.push(now.step)
          save()
        }
        const timer = setTimeout(judge, 50)
        settle = judge
      }, true)

      const isTyped = (el) => el?.isContentEditable || isField(el) && !ticks(el) && !isPress(el) && !el.options && el.type !== 'range'
      const busyNow = () => {
        const now = document.hasFocus() && isTyped(document.activeElement) || [...document.querySelectorAll('video, audio')].some((el) => !el.paused && !el.ended && !el.muted)
        if (now !== busy) port.postMessage({ busy: busy = now })
      }
      for (const type of ['focusin', 'focusout', 'focus', 'blur', 'play', 'pause', 'ended']) addEventListener(type, () => setTimeout(busyNow), true)
      let heard = 0
      const film = (e) => {
        const el = e.target
        if (returns || !(el instanceof HTMLMediaElement) || el.loop || e.type === 'timeupdate' && Math.abs(el.currentTime - heard) < 5) return
        heard = el.currentTime
        const way = wayTo(el)
        films = films.filter(([one]) => one !== way)
        if (el.currentTime && !el.ended) films.push([way, el.currentTime])
        save()
      }
      for (const type of ['timeupdate', 'pause', 'seeked', 'ended']) addEventListener(type, film, true)

      const topOf = () => {
        const near = (el) => el && words(el) === at.words
        let el = at.way && find(at.way)
        if (at.way && !near(el)) {
          // The page was written anew: the block that says the same, the nearest to where it stood.
          const same = at.words ? [...document.querySelectorAll(BLOCKS)].filter(near) : []
          const off = (one) => Math.abs(one.getBoundingClientRect().top + scrollY - at.y)
          el = same.reduce((best, one) => !best || off(one) < off(best) ? one : best, null) ?? (at.words ? null : el)
        }
        return el ? el.getBoundingClientRect().top + scrollY + at.by : at.y
      }
      const put = () => {
        let there = true
        for (const [way, x, y] of at?.inner ?? []) {
          const el = find(way)
          if (el) { scrolled.add(el); if (Math.abs(el.scrollTop - y) > 1 || Math.abs(el.scrollLeft - x) > 1) { there = false; el.scrollTo({ left: x, top: y, behavior: 'instant' }) } }
        }
        const top = at ? topOf() : 0
        if (at && Math.abs(scrollY - top) > 1) { there = false; scrollTo({ left: at.x, top, behavior: 'instant' }) }
        return there
      }
      addEventListener('resize', () => {
        const turned = innerWidth !== wide
        wide = innerWidth
        if (turned && !returns && at) put()
      })

      const again = (el, how, was) => {
        if (how === 'press') return words(el) === was && el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, composed: true, view: window }))
        if (!isField(el) || `${el.type}/${el.name}` !== how || hides(el) || el.disabled || el.readOnly) return
        if (JSON.stringify(value(el)) === JSON.stringify(was)) return
        if (ticks(el)) return el.click()
        if (Array.isArray(was)) [...el.options].forEach((o, i) => { o.selected = !!was[i] })
        else Object.getOwnPropertyDescriptor(Object.getPrototypeOf(el), 'value').set.call(el, was)
        el.dispatchEvent(new Event('input', { bubbles: true }))
        el.dispatchEvent(new Event('change', { bubbles: true }))
      }
      /** Puts him back. `shown` is called when the page can be seen: he does not watch it being done. */
      const back = (shown) => {
        if (!was) return shown()
        const began = performance.now(), his = ['pointerdown', 'wheel', 'keydown', 'touchstart', 'click', 'change'], { play } = HTMLMediaElement.prototype
        HTMLMediaElement.prototype.play = () => Promise.resolve()
        let next = 0, still = 0, seen = false, done = false, waited = began
        const see = () => { if (!seen) { seen = true; shown() } }
        const end = (e) => {
          if (done || e && !e.isTrusted) return
          done = true
          for (const type of his) removeEventListener(type, end, true)
          HTMLMediaElement.prototype.play = play
          returns = false
          see()
        }
        for (const type of his) addEventListener(type, end, true)
        for (const [way, second] of films) {
          const el = find(way)
          if (!(el instanceof HTMLMediaElement)) continue
          if (el.readyState) el.currentTime = second
          else el.addEventListener('loadedmetadata', () => { el.currentTime = second }, { once: true })
        }
        const go = () => {
          if (done) return
          const now = performance.now()
          for (; next < steps.length; next++, waited = now) {
            const [way, how, was] = steps[next], el = find(way)
            // What an earlier step brings may take a moment.
            if (!el && now - waited < 300 && now - began < BACK_MS) break
            if (el) again(el, how, was)
          }
          if (next >= steps.length) {
            // A shorter page than it was has no such place: it is as near as it gets.
            if (put() || now - began > BACK_MS) still ||= now
            else still = 0
            if (still && now - still > 50) see()
            if (still && now - still > HOLD_MS && document.readyState === 'complete') return end()
          }
          if (now - began > BACK_MS) see()
          if (now - began > 3 * BACK_MS) return end()
          requestAnimationFrame(go)
        }
        go()
      }
      // A press that asked the app for something is not made again, and words that went to the agent are not written again.
      // One that asked before he pressed anything here was among those made again, whichever it was.
      const asked = () => { if (!own) steps = steps.filter(([, how]) => how !== 'press'); else if (press) { press.asked = true; steps = steps.filter((step) => step !== press.step) } save() }
      const sent = () => { steps = steps.filter(([, how]) => how === 'press'); save() }
      // Nor is one that put a question to him: he would be asked as he comes in.
      for (const name of ['alert', 'confirm', 'prompt']) {
        const ask = window[name]
        window[name] = (...all) => {
          if (returns) return name === 'confirm' ? false : name === 'prompt' ? null : undefined
          asked()
          return ask.apply(window, all)
        }
      }
      return { back, asked, sent, answers: () => { answers = true; save() } }
    }

    // Films handed over. The element says the address it was given; it plays the Blob made of what came.
    const files = new Map()
    const waits = new Map()
    const hand = () => {
      const src = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, 'src')
      const { play, load } = HTMLMediaElement.prototype
      const { setAttribute, removeAttribute } = Element.prototype
      const give = (el, n) => {
        const file = files.get(n)
        if (file) return src.set.call(el, file)
        removeAttribute.call(el, 'src')
        waits.set(el, { n, play: el.autoplay })
        port.postMessage({ film: n })
      }
      Object.defineProperty(HTMLMediaElement.prototype, 'src', {
        ...src,
        set(address) {
          waits.delete(this)
          const n = partOf(String(address))
          if (n) give(this, n)
          else src.set.call(this, address)
        },
      })
      HTMLMediaElement.prototype.setAttribute = function (name, value) {
        if (name.toLowerCase() === 'src') this.src = value
        else setAttribute.call(this, name, value)
      }
      HTMLMediaElement.prototype.removeAttribute = function (name) {
        if (name.toLowerCase() === 'src') waits.delete(this)
        removeAttribute.call(this, name)
      }
      HTMLMediaElement.prototype.load = function () { if (!waits.has(this)) load.call(this) }
      HTMLMediaElement.prototype.play = function () {
        const wait = waits.get(this)
        if (!wait) return play.call(this)
        wait.play = true
        return Promise.resolve()
      }
      HTMLMediaElement.prototype.pause = new Proxy(HTMLMediaElement.prototype.pause, {
        apply(pause, el) {
          const wait = waits.get(el)
          if (wait) wait.play = false
          Reflect.apply(pause, el, [])
        },
      })
      // Those in the page's own words, whose address `quiet` put by.
      new MutationObserver((changes) => {
        for (const { addedNodes } of changes) for (const node of addedNodes) {
          if (!(node instanceof Element)) continue
          for (const el of [node, ...node.querySelectorAll('video, audio, source')]) {
            const media = el instanceof HTMLMediaElement ? el : el instanceof HTMLSourceElement && el.parentElement instanceof HTMLMediaElement ? el.parentElement : null
            const n = media && partOf(el.getAttribute(PUT_BY))
            if (n) el.removeAttribute(PUT_BY)
            if (n && !waits.has(media)) give(media, n)
          }
        }
      }).observe(document, { childList: true, subtree: true })
    }

    // The reader of a page asks for a film the moment it reads its tag, before anything here hears of it. So the address
    // stands under another name in the words written, and a tag is written when it is whole.
    let rest = ''
    const quiet = (words, end) => {
      const all = rest + words, open = end ? -1 : all.lastIndexOf('<')
      const cut = open >= 0 && all.length - open < 4000 && !all.includes('>', open) ? open : all.length
      rest = all.slice(cut)
      return all.slice(0, cut).replace(/(<(?:video|audio|source)\b[^>]*?\s)src(?=\s*=\s*["']?\/w\/)/gi, `$1${PUT_BY}`)
    }

    // Until there is something to see, the app shows that the page is coming. A browser draws nothing before the page's
    // stylesheets are in, so its words alone are not yet that. Nor are they in another font than their own: each line
    // then broke anew, and all below it moved, when the letters came. Letters that are slow are not waited for.
    let drawn = false
    const lacking = new Set()
    const show = () => {
      if (drawn) return
      drawn = true
      const tell = () => whole(() => place.back(() => requestAnimationFrame(() => port.postMessage({ drawn }))))
      // Read so that the page is laid out: before that no letters are asked for, and Safari asks for them only a turn later.
      // It says "error" of a font it draws without for now, so each one that was asked for is asked itself.
      void document.body?.offsetHeight
      setTimeout(() => {
        const asked = [...document.fonts].filter((f) => f.status !== 'unloaded' && f.status !== 'loaded').map((f) => f.load())
        if (!asked.length) return tell()
        void Promise.race([Promise.allSettled(asked), new Promise((done) => setTimeout(done, LETTERS_MS))]).then(tell)
      })
    }
    const look = () => {
      const styled = [...document.querySelectorAll('link[rel~="stylesheet" i][href]')].every((l) => l.sheet || l.disabled || lacking.has(l) || !matchMedia(l.media || 'all').matches)
      if (styled && (document.body?.querySelector('img, svg, video, canvas') || document.body?.innerText.trim())) show()
    }

    // He is put back in a page that is here to its end; one that comes slowly is seen as it comes, and waits for him no less.
    let hands = false, was = null, place = null, ended = false
    const whens = []
    const whole = (then) => { if (ended || !was) then(); else { whens.push(then); setTimeout(() => port.postMessage({ drawn }), BACK_WAITS_MS) } }
    port.onmessage = ({ data }) => {
      if ('hand' in data) hands = true
      else if ('place' in data) was = data.place
      else if ('asked' in data) place?.asked()
      else if ('sent' in data) place?.sent()
      else if ('answers' in data) place?.answers()
      else if ('words' in data) {
        if (!begun) {
          begun = true
          if (was?.hash) History.prototype.replaceState.call(history, null, '', was.hash)
          document.open()
          addEventListener('error', failed, true)
          addEventListener('error', (e) => { if (e.target instanceof HTMLLinkElement) { lacking.add(e.target); look() } }, true)
          // An element's own load never reaches the window.
          document.addEventListener('load', (e) => { if (e.target instanceof HTMLLinkElement) look() }, true)
          addEventListener('load', show)
          // A phone's keyboard makes the page shorter: the field he types in stays in what is left of it. One he had scrolled away
          // from stays away.
          let high = innerHeight
          addEventListener('resize', () => {
            const was = high, el = document.activeElement
            high = innerHeight
            if (high >= was || !el?.matches('input, textarea, select, [contenteditable]')) return
            const { top, bottom } = el.getBoundingClientRect()
            if (bottom > 0 && top < was) el.scrollIntoView({ block: 'nearest' })
          })
          ownSteps()
          place = keepsPlace(was)
          if (hands) hand()
        }
        document.write(hands ? quiet(data.words) : data.words)
        look()
      } else if ('end' in data) {
        if (rest) document.write(quiet('', true))
        document.close()
        ended = true
        for (const then of whens.splice(0)) then()
        look()
      }
      else if ('again' in data) for (const [el, was] of lost) { was.tries = 0; if (el.isConnected && broken(el)) again(el) }
      else if ('film' in data) {
        if (data.file) files.set(data.film, URL.createObjectURL(data.file))
        for (const [el, wait] of waits) {
          if (wait.n !== data.film) continue
          waits.delete(el)
          el.src = files.get(wait.n) ?? ''
          if (wait.play) el.play().catch(() => {})
        }
      }
    }
  })
  // At its end, not before: a page still being read is not written anew.
  addEventListener('load', () => setTimeout(() => parent.postMessage({ vocorum: 'frame', keeps: true }, '*')), { once: true })
})()
