import { readFileSync } from 'node:fs'
import { isDeepStrictEqual } from 'node:util'

// Use the picker shipped by the commit under test. The asset directory also holds retired names.
const catalogue: { id: string }[] = JSON.parse(readFileSync(new URL('../../web/src/app-icons.json', import.meta.url), 'utf8'))
const visible = catalogue.map(({ id }) => id)

type IconReport = {
  info?: { features?: unknown }
  icons?: { scope?: unknown; current?: unknown; choices?: unknown }
  iconBad?: { error?: unknown }
}

// An upgrade fixture names the prior selection independently. Never infer it from the report.
export function matchesHomeIcons(report: IconReport, install: 'fresh' | { retained: string }): boolean {
  const features = report?.info?.features
  const icons = report?.icons
  const refusal = report?.iconBad?.error
  const expected = install === 'fresh' ? visible[0] : install.retained
  return Array.isArray(features) && features.includes('app-icon') && icons?.scope === 'home'
    && typeof expected === 'string' && visible.includes(expected) && icons.current === expected
    && isDeepStrictEqual(icons.choices, visible)
    && typeof refusal === 'string' && /^UNKNOWN_ICON:/.test(refusal)
}
