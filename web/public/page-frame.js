// What a Workspace page's frame loads first (/w/:file/:name/frame, src/workspace-items.ts puts these lines in it): a few lines, under the page's own policy, that write
// the page as its words come. The app asks for them in parts (web/src/page-arrival.ts), because its web view is given a
// file only when its last byte is there, and a browser starts one again from nothing after a break. The frame can reach
// nothing by itself, with these lines as without them: it is handed words, and it writes them down.
//
// They stay for what a page cannot do for itself: a picture or film of its own (page-parts.ts) that a break took is asked
// for again, and where the web view cannot play a film from the hub, the app hands it over whole.

// It is told: { words } the next of the page, { end } that was all, { hand } films are handed over (this web view cannot play
// them from their address), { again } the hub is back, { film, file } one that was asked for, or no file: it is not coming.

(() => {
  const base = location.pathname.replace(/frame$/, '')
  const partOf = (address) => {
    const at = address ? new URL(address, location.href) : null
    const n = at?.origin === new URL(location.href).origin && at.pathname.startsWith(base) ? at.pathname.slice(base.length) : ''
    return /^\d+$/.test(n) ? n : null
  }
  const PUT_BY = 'data-film-src'
  const LETTERS_MS = 800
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
      const tell = () => requestAnimationFrame(() => port.postMessage({ drawn }))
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

    let hands = false
    port.onmessage = ({ data }) => {
      if ('hand' in data) hands = true
      else if ('words' in data) {
        if (!begun) {
          begun = true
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
          if (hands) hand()
        }
        document.write(hands ? quiet(data.words) : data.words)
        look()
      } else if ('end' in data) {
        if (rest) document.write(quiet('', true))
        document.close()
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
  addEventListener('load', () => setTimeout(() => parent.postMessage({ vocorum: 'frame' }, '*')), { once: true })
})()
