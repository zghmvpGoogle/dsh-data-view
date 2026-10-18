// In-page accessibility audit helpers for the screenshot scripts: WCAG AA text contrast and horizontal overflow.
// `contrast(page)` returns the text elements below AA (4.5:1, 3:1 for large text), grouped by colour pair.

/** Text contrast failures on the current page. */
export async function contrast(page, scope = 'body') {
  return page.evaluate(root => {
    const canvas = document.createElement('canvas')
    canvas.width = canvas.height = 1
    const ctx = canvas.getContext('2d', { willReadFrequently: true })
    /** Any CSS colour as [r, g, b, a] (the canvas resolves color-mix and friends). */
    const rgba = css => {
      ctx.clearRect(0, 0, 1, 1)
      ctx.fillStyle = '#000'
      ctx.fillStyle = css
      ctx.fillRect(0, 0, 1, 1)
      const [r, g, b, a] = ctx.getImageData(0, 0, 1, 1).data
      return [r, g, b, a / 255]
    }
    const over = (top, bottom) => {
      const a = top[3] + bottom[3] * (1 - top[3])
      return a === 0 ? [0, 0, 0, 0] : [0, 1, 2].map(i => (top[i] * top[3] + bottom[i] * bottom[3] * (1 - top[3])) / a).concat(a)
    }
    const lum = ([r, g, b]) => [r, g, b].map(v => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4 }).reduce((s, v, i) => s + v * [0.2126, 0.7152, 0.0722][i], 0)
    const ratio = (a, b) => { const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p); return (x + 0.05) / (y + 0.05) }
    const background = el => {
      let color = [0, 0, 0, 0]
      for (let node = el; node; node = node.parentElement) {
        const style = getComputedStyle(node)
        if (style.backgroundImage !== 'none') return null
        color = over(color, rgba(style.backgroundColor))
        if (color[3] >= 0.999) return color
      }
      return over(color, rgba(getComputedStyle(document.body).backgroundColor))
    }
    const found = new Map()
    const scopeEl = document.querySelector(root) ?? document.body
    for (const el of scopeEl.querySelectorAll('*')) {
      if (!el.isConnected || !(el instanceof HTMLElement) && !(el instanceof SVGElement)) continue
      const own = [...el.childNodes].some(n => n.nodeType === 3 && n.textContent.trim())
      if (!own) continue
      const style = getComputedStyle(el)
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.height === 0 || style.visibility === 'hidden' || style.display === 'none' || Number(style.opacity) === 0) continue
      if (el.closest('[disabled], [aria-disabled="true"]')) continue
      const bg = background(el)
      if (!bg) continue
      const fg = over(rgba(style.color), bg)
      const size = parseFloat(style.fontSize), bold = Number(style.fontWeight) >= 700
      const need = size >= 24 || (size >= 18.66 && bold) ? 3 : 4.5
      const value = ratio(fg, bg)
      if (value >= need) continue
      const key = `${style.color}|${bg.map(Math.round)}|${size}`
      const entry = found.get(key) ?? { ratio: Math.round(value * 100) / 100, need, color: style.color, background: `rgb(${bg.slice(0, 3).map(Math.round)})`, size, count: 0, sample: '', selector: '' }
      entry.count += 1
      if (!entry.sample) {
        entry.sample = el.textContent.trim().slice(0, 40)
        entry.selector = `${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.split(/\s+/)[0]}` : ''}`
      }
      found.set(key, entry)
    }
    return [...found.values()].sort((a, b) => a.ratio - b.ratio)
  }, scope)
}

/** Elements that stick out of the viewport on the right (a horizontal scrollbar for the user). */
export async function overflow(page, scope = 'body') {
  return page.evaluate(root => {
    const limit = document.documentElement.clientWidth
    const out = []
    for (const el of (document.querySelector(root) ?? document.body).querySelectorAll('*')) {
      const rect = el.getBoundingClientRect()
      if (rect.width === 0 || rect.right <= limit + 1) continue
      // A box inside a scrolling container is allowed to be wide.
      let clipped = false
      for (let node = el.parentElement; node && node !== document.body; node = node.parentElement) {
        const overflowX = getComputedStyle(node).overflowX
        if (overflowX !== 'visible' && node.getBoundingClientRect().right <= limit + 1) { clipped = true; break }
      }
      if (!clipped) out.push(`${el.tagName.toLowerCase()}${typeof el.className === 'string' && el.className ? `.${el.className.split(/\s+/)[0]}` : ''} right=${Math.round(rect.right)} > ${limit}`)
    }
    return [...new Set(out)].slice(0, 12)
  }, scope)
}
