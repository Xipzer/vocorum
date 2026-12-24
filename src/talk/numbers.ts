// Numbers and what stands with them, written out as an English speaker says them. Not every voice can read
// figures, and none knows that $12.50 is "twelve dollars fifty".

const ONES = 'zero one two three four five six seven eight nine ten eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen'.split(' ')
const TENS = 'zero ten twenty thirty forty fifty sixty seventy eighty ninety'.split(' ')
const LARGE = [[1e12, 'trillion'], [1e9, 'billion'], [1e6, 'million'], [1e3, 'thousand'], [100, 'hundred']] as const
const ORDINAL: Record<string, string> = { one: 'first', two: 'second', three: 'third', five: 'fifth', eight: 'eighth', nine: 'ninth', twelve: 'twelfth' }
const MONEY: Record<string, [string, string]> = { $: ['dollar', 'dollars'], '£': ['pound', 'pounds'], '€': ['euro', 'euros'] }
const MANY: Record<string, string> = { k: 'thousand', K: 'thousand', m: 'million', M: 'million', bn: 'billion', B: 'billion' }
const UNITS: Record<string, [string, string]> = {
  KB: ['kilobyte', 'kilobytes'], MB: ['megabyte', 'megabytes'], GB: ['gigabyte', 'gigabytes'], TB: ['terabyte', 'terabytes'],
  ms: ['millisecond', 'milliseconds'], s: ['second', 'seconds'], min: ['minute', 'minutes'], h: ['hour', 'hours'],
  mm: ['millimetre', 'millimetres'], cm: ['centimetre', 'centimetres'], km: ['kilometre', 'kilometres'], kg: ['kilogram', 'kilograms'],
  px: ['pixel', 'pixels'], '%': ['percent', 'percent'], '°C': ['degree Celsius', 'degrees Celsius'], '°F': ['degree Fahrenheit', 'degrees Fahrenheit'], '°': ['degree', 'degrees'],
}
const MONTHS = 'January February March April May June July August September October November December'.split(' ')

function whole(n: number): string {
  if (n < 20) return ONES[n]!
  if (n < 100) return TENS[Math.floor(n / 10)]! + (n % 10 ? `-${ONES[n % 10]}` : '')
  const [size, name] = LARGE.find(([size]) => n >= size)!
  const rest = n % size
  return `${whole(Math.floor(n / size))} ${name}${rest ? `${rest < 100 ? ' and' : ''} ${whole(rest)}` : ''}`
}
const digits = (text: string) => [...text].map((d) => ONES[Number(d)]).join(' ')
/** A figure as it is written: 1,204 or 0.35 or 007. */
function figure(text: string): string {
  const [int = '', part] = text.replaceAll(',', '').split('.')
  // A long one is a name, not an amount.
  const first = (int.length > 1 && int.startsWith('0')) || (int.length > 6 && !text.includes(',')) ? digits(int) : whole(Number(int))
  return part === undefined ? first : `${first} point ${digits(part)}`
}
const ordinal = (n: number) => whole(n).replace(/[a-z]+$/, (last) => ORDINAL[last] ?? `${last.replace(/y$/, 'ie')}th`)
const year = (n: number) => (n % 1000 < 10 ? whole(n) : `${whole(Math.floor(n / 100))} ${n % 100 === 0 ? 'hundred' : n % 100 < 10 ? `oh ${ONES[n % 100]}` : whole(n % 100)}`)
const N = String.raw`\d{1,3}(?:,\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?`
const FREE = String.raw`(?<![\p{L}\d.,])`

export function sayNumbers(text: string): string {
  if (!/\d/.test(text)) return text
  const of = (n: string, [one, more]: [string, string]) => `${figure(n)} ${n === '1' ? one : more}`
  return text
    .replace(/(?<![\d-])(\d{4})-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])(?![\d-])/g, (_, y, m, d) => `${MONTHS[Number(m) - 1]} ${ordinal(Number(d))} ${year(Number(y))}`)
    .replace(/(?<![\d:])([01]?\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?(?![\d:])/g, (_, h, m) => `${whole(Number(h))} ${m !== '00' ? (m[0] === '0' ? `oh ${ONES[Number(m)]}` : whole(Number(m))) : Number(h) > 12 || h === '00' ? 'hundred' : "o'clock"}`)
    .replace(/\d+(?:-\d+){2,}/g, (name) => name.split('-').map(digits).join(', '))
    .replace(/\d+(?:\.\d+){2,}/g, (version) => version.split('.').map((n) => figure(n)).join(' point '))
    .replace(new RegExp(String.raw`([$£€])(${N}) ?(k|K|m|M|bn|B|thousand|million|billion)?(?![\p{L}\d])`, 'gu'), (_, sign: string, n: string, many?: string) => {
      const [one, more] = MONEY[sign]!
      const [int, small] = n.split('.')
      if (many) return `${figure(n)} ${MANY[many] ?? many} ${more}`
      return small?.length === 2 ? `${of(int!, [one, more])}${Number(small) ? ` ${whole(Number(small))}` : ''}` : of(n, [one, more])
    })
    .replace(new RegExp(String.raw`(?<=\d)-(?=\d)`, 'g'), ' to ')
    .replace(new RegExp(String.raw`${FREE}(${N}) ?(${Object.keys(UNITS).sort((a, b) => b.length - a.length).join('|')})(?![\p{L}\d])`, 'gu'), (_, n: string, unit: string) => of(n, UNITS[unit]!))
    .replace(/(?<![\p{L}\d.,])(\d{1,4})(st|nd|rd|th)(?![\p{L}\d])/gu, (_, n) => ordinal(Number(n)))
    .replace(/(?<![\p{L}\d.,$])(?:19|20)\d\d(?![\p{L}\d]|[.,]\d)/gu, (n) => year(Number(n)))
    // A name with figures in it: "v2", "R194".
    .replace(/(?<=\p{L})(?=\d)|(?<=\d)(?=\p{L})/gu, ' ')
    .replace(/(?<=^|\s)-(?=\d)/g, 'minus ')
    .replace(new RegExp(N, 'g'), (n) => figure(n))
}
