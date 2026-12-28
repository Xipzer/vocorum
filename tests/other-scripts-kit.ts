// The made-up hub of every walk (surfaces-kit.ts, states-kit.ts) with its names and words in another script: each English word the
// hub says is exchanged for one of that script, the same each time, as it comes into the page, and so is a word the walk looks
// for. The app's own words stay English, as they do for everybody. And what is judged there: `readScripts`.
import fs from 'node:fs'
import path from 'node:path'
import type { Locator, Page } from 'playwright-core'

type Words = { /** For a word of one or two letters. */ short: string[]; stem: string[]; after: string[]; before: string[]; /** Between two words. */ gap: string; /** Which words stay English, by their number in the list. */ keeps?: (i: number, word: string) => boolean }
const list = (words: string) => words.split(' ')
const ARABIC: Words = {
  short: list('من في كل لا ثم قد هل ما عن لم أو إن'),
  stem: list('مرفأ سفينة مدينة منارة صباح شبكة تقرير مستودع إصدار قارب جسر بحر نور كتاب جدول رسالة عمل صورة غرفة حديقة طريق ميناء سماء قلم بيت ورق خريطة شجرة ساعة مفتاح فريق موقع مشروع خادم ملف مجلد قائمة مهمة إجابة سؤال مُهِمّ جِسْرٌ'),
  after: ['', ...list('ات ها نا كم ون ين هم')], before: list('ال وال بال لل و ف'), gap: ' ',
}
export const SCRIPTS = {
  Arabic: ARABIC,
  Hebrew: {
    short: list('של על את לא גם כי או עם זה כל הם מה'),
    stem: list('נמל סירה גשר מגדלור ספינה תזכורת מערכת תוצאה שלום בוקר רשת דוח מחסן גרסה ים אור ספר לוח הודעה עבודה תמונה חדר גינה דרך שמיים עט בית נייר מפה עץ שעון מפתח צוות אתר מיזם שרת קובץ תיקייה רשימה משימה שָׁלוֹם בֹּקֶר'),
    after: ['', ...list('ים ות י נו כם הם ית')], before: list('ה ו ב ל מ וה'), gap: ' ',
  },
  Hindi: {
    short: list('का की में और है ने से को पर यह वह भी'),
    stem: list('नाव पानी समुद्र बंदरगाह परियोजना सूचना कार्यक्रम सुबह पुल नगर प्रकाश पुस्तक तालिका संदेश काम चित्र कमरा बगीचा रास्ता आकाश क़लम घर काग़ज़ मानचित्र पेड़ घड़ी कुंजी दल स्थल सर्वर फ़ाइल फ़ोल्डर सूची कार्य उत्तर प्रश्न विद्युत् दुर्घटना'),
    after: ['', ...list('ओं ें ियाँ ीय ता वाला पूर्ण')], before: list('प्रति अति सह पुनः अर्ध महा'), gap: ' ',
  },
  Thai: {
    short: list('ที่ นี้ ไป มา ปู ผู้ สู้ น้ำ ดี ปี่ ซื้อ ขึ้น'),
    stem: list('เรือ ท่าเรือ ญี่ปุ่น ผู้ใหญ่ กุ้ง เพื่อน ตั้งค่า ประภาคาร เครื่องมือ สะพาน เมือง แสง หนังสือ ตาราง ข้อความ งาน รูป ห้อง สวน ถนน ท้องฟ้า ปากกา บ้าน กระดาษ แผนที่ ต้นไม้ นาฬิกา กุญแจ ทีม เว็บไซต์ โครงการ เซิร์ฟเวอร์ ไฟล์ โฟลเดอร์ รายการ หน้าที่ คำตอบ คำถาม ปฏิทิน ฤๅษี'),
    after: ['', ...list('ใหม่ ใหญ่ เก่า ทั้งหมด ของผู้ใช้ ที่นี่ ปัจจุบัน')], before: list('การ ความ ผู้ ที่ นัก ช่าง'), gap: '',
  },
  Chinese: {
    short: list('的 在 和 了 是 有 不 这 那 我 你 他'),
    stem: list('港口 灯塔 码头 项目 网站 发布 时间表 数据库 服务器 工作室 图书馆 更新 桥梁 城市 海洋 光线 书籍 表格 消息 工作 图片 房间 花园 道路 天空 钢笔 房屋 纸张 地图 树木 时钟 钥匙 团队 文件 目录 列表 任务 回答 问题 龘龘'),
    after: ['', ...list('们 系统 中心 管理 计划 记录 报告')], before: list('新 大 小 总 副 自动'), gap: '',
  },
  Japanese: {
    short: list('の を は が に で と も へ や か ね'),
    stem: list('港 灯台 時刻表 お知らせ プロジェクト サーバー 船 橋 街 海 光 本 表 メッセージ 仕事 写真 部屋 庭 道 空 ペン 家 紙 地図 木 時計 鍵 チーム ファイル フォルダー 一覧 任務 答え 質問 ワークスペース ありがとう 東京都 ダウンロード スケジュール 設定'),
    after: ['', ...list('たち 一覧 管理 の記録 センター システム です')], before: list('新 大 小 総 自動 お'), gap: '',
  },
  Korean: {
    short: list('및 이 그 저 수 것 등 더 안 못 잘 왜'),
    stem: list('항구 등대 서버 프로젝트 작업실 시간표 도서관 배 다리 도시 바다 빛 책 표 메시지 작업 사진 방 정원 길 하늘 펜 집 종이 지도 나무 시계 열쇠 팀 웹사이트 파일 폴더 목록 임무 대답 질문 업데이트 데이터베이스 설정 뷁쀍'),
    after: ['', ...list('들 에서 으로 관리 계획 기록 보고서')], before: list('새 큰 작은 총 자동 첫'), gap: ' ',
  },
  Greek: {
    short: list('και το η σε με να ο οι τα ως ή αν'),
    stem: list('λιμάνι φάρος πλοίο γέφυρα πόλη θάλασσα φως βιβλίο πίνακας μήνυμα εργασία εικόνα δωμάτιο κήπος δρόμος ουρανός στυλό σπίτι χαρτί χάρτης δέντρο ρολόι κλειδί ομάδα ιστότοπος έργο διακομιστής αρχείο φάκελος λίστα καθήκον απάντηση ερώτηση Ἀθῆναι Ώρα πρόγραμμα ενημέρωση εγκατάσταση πρωί βράδυ'),
    after: ['', ...list('ς ων ους ικό ότητα μός άκι')], before: list('υπερ συν προ αντι επι μετα'), gap: ' ',
  },
  Russian: {
    short: list('и на в с по за от из не что как но'),
    stem: list('порт маяк корабль мост город море свет книга таблица сообщение работа картина комната сад дорога небо ручка дом бумага карта дерево часы ключ команда сайт проект сервер файл папка список задача ответ вопрос Ёжик Йогурт расписание обновление установка утро вечер'),
    after: ['', ...list('ы ов ами ность ский ник ция')], before: list('пере сверх под над само раз'), gap: ' ',
  },
  Vietnamese: {
    short: list('và ở là có đã Ở Ấn Ổ Ừ kỹ để sẽ'),
    stem: 'cảng|biển|đèn|tàu|cầu|thành phố|ánh sáng|quyển sách|bảng|tin nhắn|công việc|bức ảnh|căn phòng|khu vườn|con đường|bầu trời|cây bút|ngôi nhà|tờ giấy|bản đồ|cái cây|đồng hồ|chìa khoá|nhóm|trang|dự án|máy chủ|tập tin|thư mục|danh sách|nhiệm vụ|trả lời|câu hỏi|Nguyễn|Ẩm thực|Kỹ thuật|cập nhật|cài đặt|buổi sáng|buổi tối'.split('|'),
    after: ['', ' mới', ' lớn', ' cũ', ' của Nguyễn', ' Ộ', ' này', ' Ỹ'], before: ['Những ', 'Các ', 'Mỗi ', 'Một ', 'ẤN ', 'Đều '], gap: ' ',
  },
  // Words of forty letters and more, with nowhere to break.
  German: {
    short: list('und an für über Öl Äther zu Übung groß da so wo'),
    stem: list('Donaudampfschifffahrtsgesellschaft Rindfleischetikettierung Kraftfahrzeughaftpflicht Grundstücksverkehrsgenehmigung Arbeiterunfallversicherung Bundesausbildungsförderung Straßenbahnhaltestelle Nahrungsmittelunverträglichkeit Geschwindigkeitsbegrenzung Verkehrsinfrastruktur Telekommunikation Betäubungsmittelverschreibung Steuervergünstigung Lebensversicherungsgesellschaft Unabhängigkeitserklärung Wohnungsbauförderung Schifffahrtsuntersuchung Hafenmeisterwohnung Leuchtturmbeleuchtung Wasserstandsmeldung Zeitplanerstellung Brückeninstandhaltung Bibliotheksverwaltung Benachrichtigungseinstellung Datensicherung Veröffentlichung Aktualisierung Aufgabenverteilung Verzeichnisstruktur Schlüsselbundverwaltung'),
    after: ['', ...list('skapitän sordnung sgesetz süberwachung sprüfung samt sanlage')], before: list('Ober Unter Haupt Neben Zwischen Sonder'), gap: ' ',
  },
  // Names of emoji alone: families, flags, tones of skin, digits in a box.
  emoji: {
    short: list('🔥 ⚓ 🌊 1️⃣ ❤️ ✈️ 🇯🇵 👍🏽'),
    stem: list('👨‍👩‍👧‍👦 🏳️‍🌈 👍🏽 🇯🇵 1️⃣ 🚢 ⚓ 🌊 🔥 🎉 🧑🏿‍🚀 ❤️ ☎️ ✈️ ⛵ 🗼 🌉 🏙️ 📚 🧾 ✉️ 🛠️ 🖼️ 🚪 🌳 🛣️ ☁️ 🖊️ 🏠 📄 🗺️ 🌲 🕰️ 🔑 👥 🌐 📁 📋 ✅ ❓ 🐙 🧭 🏴󠁧󠁢󠁥󠁮󠁧󠁿 🫱🏻‍🫲🏿 👩‍❤️‍💋‍👨 🧜🏼‍♀️'),
    after: list('🚢 ⚓ 🌊 🔥 🎉 👨‍👩‍👧‍👦 🏳️‍🌈 🇯🇵'), before: list('🎉 🔥 👍🏽 🇯🇵 ❤️ ⛵'), gap: '',
  },
  // English words inside Arabic, and the other way.
  mixed: { ...ARABIC, keeps: (i) => i % 2 === 0 },
} satisfies Record<string, Words>
export type Script = keyof typeof SCRIPTS

const KITS = ['demo-bot', 'surfaces-kit', 'states-kit', 'scenes-kit', 'dock-kit', 'friends-kit', 'usage-fixture', 'app-dress-kit', 'kimaki-model-bot']
/** Names a computer or a program has to have in plain letters, words the app reads a bot's text by, and names of products. */
const STAYS = new Set(list('hour day limit weekly workstation studio laptop attic cellar boat tower pc service timer bash shell read write edit grep thought thinking question permission required type pattern accept always reject deny vocorum claude opus sonnet gpt gemini anthropic openai chatgpt opencode kimaki discord max pro free build main model provider applies footer http https www example com org md ts js pdf png zip ogg wav webm bin csv txt spoiler voice'))
const pieces = (word: string) => { let h = 2166136261; for (const c of word) h = Math.imul(h ^ c.charCodeAt(0), 16777619) >>> 0; return () => (h = (Math.imul(h, 1103515245) + 12345) >>> 0) >>> 8 }
const tables = new Map<Script, Record<string, string>>()
/** Every English word of the kits with its own word in that script. */
export function tableOf(script: Script) {
  let table = tables.get(script)
  if (table) return table
  const words: Words = SCRIPTS[script], used = new Set<string>()
  const english = [...new Set([...KITS.flatMap((kit) => fs.readFileSync(path.join(import.meta.dirname, `${kit}.ts`), 'utf8').match(/[A-Za-z]+/g) ?? []), ...list('Home General Owner Admin Friends Members')].filter((w) => !(w.length > 1 && w === w.toUpperCase()) && !/[a-z][A-Z]/.test(w)).map((w) => w.toLowerCase()))].filter((w) => !STAYS.has(w)).sort()
  table = {}
  for (const [i, word] of english.entries()) {
    if (words.keeps?.(i, word)) continue
    const next = pieces(word), of = (from: string[]) => from[next() % from.length]!
    for (let tries = 0; ; tries++) {
      const long = word.length + Math.floor(tries / 8) * 3
      const one = long <= 2 ? of(words.short) : long <= 5 ? of(words.stem) : long <= 8 ? of(words.stem) + of(words.after) : of(words.before) + of(words.stem) + of(words.after)
      if (used.has(one) && tries < 200) continue
      used.add(one); table[word] = one
      break
    }
  }
  tables.set(script, table)
  return table
}

/** Runs in the page before anything of the app: what the hub answers is read as if it had been written in that script. */
const translate = ({ table, gap }: { table: Record<string, string>; gap: string }) => {
  const KEYS = new Set(['name', 'global_name', 'username', 'nick', 'title', 'topic', 'content', 'description', 'label', 'text', 'detail', 'placeholder', 'note', 'words', 'why', 'project', 'owner', 'calls', 'role_line', 'prompt', 'filename', 'line', 'answer', 'subject', 'bio', 'parts', 'in', 'for'])
  const said = ((window as unknown as { said: Set<string> }).said = new Set<string>())
  const words = (text: string) => text.replace(/[A-Za-z]+(?:[ ][A-Za-z]+)*/g, (run) => run.split(' ').reduce((all, word, i, list) => {
    const own = word.length > 1 && word === word.toUpperCase() ? undefined : table[word.toLowerCase()], before = i ? list[i - 1]! : '', was = i ? table[before.toLowerCase()] : undefined
    return `${all}${i ? (own !== undefined && was !== undefined ? gap : ' ') : ''}${own ?? word}`
  }, ''))
  // Links, code, mentions, names of a model and of a file's kind stay as they are written.
  const CODE = /https?:\/\/\S+|`[^`]*`|<[^>\s][^>]*>|\b[a-z]+(?:-[a-z]+)*-\d[\w.-]*|\.[a-z\d]{2,5}\b|\bSPOILER_|[\w.]+@[\w.]+/gi
  const line = (text: string): string => {
    if (/^-# \*.*⋅/.test(text) || /^-# (✗|clicked)|▰|^⚠️|^\*\*(Type|Pattern|Set model)|^× |^(Provider|Model|Applies|Select a|Running \/|Model set)\b|^[\da-f]{7} → |^This hub takes files|^kimaki-send-/.test(text)) return text
    const head = /^(?:-# )?(?:┣ \w+ [_*]*|(?:thought|thinking) · \S+ · |\*\*Question:\*\* |[#>\-*]+ |\d+\. )?/.exec(text)![0]
    let out = head, at = head.length
    for (const m of text.matchAll(CODE)) if (m.index >= at) { out += words(text.slice(at, m.index)) + m[0]; at = m.index + m[0].length }
    return out + words(text.slice(at))
  }
  const say = (text: string) => {
    let code = false
    const out = text.split('\n').map((one) => { if (one.startsWith('```')) { code = !code; return one } return code ? one : line(one) }).join('\n')
    if (/[^\x00-\x7f]/.test(out) && out !== text) for (const one of [out, ...out.split('\n')]) if (one.trim()) said.add(one.trim())
    return out
  }
  const walk = (value: unknown, key: string, command = false): unknown => {
    // The app knows a voice note by the name it gave the file.
    if (typeof value === 'string') return KEYS.has(key) && !(command && key === 'name') && !value.startsWith('voice-message.') ? say(value) : value
    if (Array.isArray(value)) return value.map((one) => walk(one, key, command))
    if (!value || typeof value !== 'object') return value
    // How the hub's list comes in parts (state-reader.ts): each with its print, which is no word.
    const parts = (value as { pieces?: Record<string, unknown[]> }).pieces
    if (key === 'checkpoint' && parts) return { ...value, pieces: Object.fromEntries(Object.entries(parts).map(([k, list]) => [k, list.map((one) => Array.isArray(one) && typeof one[0] === 'string' ? [one[0], walk(one[1], k)] : one)])) }
    const own = command || /commands$/i.test(key)
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, key === 'fields' && k === 'value' && typeof v === 'string' ? say(v) : walk(v, k, own)]))
  }
  const parse = JSON.parse, json = Response.prototype.json, item = Storage.prototype.getItem, kept = new Set<string>()
  // What the app keeps for itself, such as a message that waits to go out, is read as it was written.
  Storage.prototype.getItem = function (key: string) { const got = item.call(this, key); if (got) kept.add(got); return got }
  JSON.parse = ((text: string, reviver?: Parameters<typeof parse>[1]) => { const got = parse.call(JSON, text, reviver); return kept.has(text) || [...kept].some((one) => one.endsWith(text)) ? got : walk(got, '') }) as typeof parse
  // What the hub says in its own words is English for everybody, as is every `error`: the app knows some of them by their words.
  const own = /\/client\/(telemetry|setup\/(health|extras|machine|reach|awake)|uploads|backup|terminal|channels\/\d+\/attachments)\b/, text = Response.prototype.text
  Response.prototype.json = async function () { const got = await json.call(this); return own.test(this.url) ? got : walk(got, '') }
  Response.prototype.text = async function () { const got = await text.call(this); if (got && own.test(this.url)) kept.add(got); return got }
}

/** What a walk looks for by its English words is found in either: the app's own words are still English. A name in a sentence of
 *  the app stands between the signs that set it apart (web/src/direction.ts). */
const either = (table: Record<string, string>, text: string | RegExp, exact = false): RegExp => {
  const escaped = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), word = (w: string) => { const own = table[w.toLowerCase()]; return own === undefined ? w : `(?:${w}|[\\u200e\\u2066\\u2067]*${escaped(own)}\\u2069?)` }
  if (typeof text === 'string') { const source = text.trim().split(/\s+/).map((part) => part.split(/([A-Za-z]+)/).map((x, i) => i % 2 ? word(x) : escaped(x)).join('')).join('\\s*'); return exact ? new RegExp(`^\\s*${source}\\s*$`) : new RegExp(source, 'i') }
  const source = text.source.replace(/\\.|\[[^\]]*\]|\(\?[:=!<]*|[A-Za-z]+(?![A-Za-z]*[?*+{])|[A-Za-z]+(?=[A-Za-z][?*+{])| /g, (one) => (one === ' ' ? '\\s*' : /^[A-Za-z]/.test(one) ? word(one) : one))
  return new RegExp(source, text.flags)
}
/** What the walk writes is written in that script too: a message, a name, a word to find among names. The hub itself, and so its
 *  search of messages, has the English words; a command and a key are typed as they are. */
const written = (script: Script, text: string, field: string) => {
  if (/^[/@:]|=/.test(text) || /Search.*messages/.test(field)) return text
  const table = tableOf(script), own = (word: string) => (word.length > 1 && word === word.toUpperCase() ? undefined : table[word.toLowerCase()])
  return text.replace(/[A-Za-z]+(?: [A-Za-z]+)*/g, (run) => run.split(' ').reduce((all, word, i, list) => `${all}${i ? (own(word) !== undefined && own(list[i - 1]!) !== undefined ? SCRIPTS[script].gap : ' ') : ''}${own(word) ?? word}`, ''))
}
const speaks = new WeakMap<Page, Script>(), taught = new WeakSet<object>()
const teach = (kind: object, pageOf: (self: never) => Page) => {
  if (taught.has(kind)) return
  taught.add(kind)
  const has = kind as Record<string, (...args: unknown[]) => unknown>
  const each = (name: string, turn: (table: Record<string, string>, args: unknown[], script: Script, self: unknown) => unknown[]) => {
    const was = has[name]
    if (was) has[name] = function (this: never, ...args: unknown[]) { const script = speaks.get(pageOf(this)); return was.apply(this, script ? turn(tableOf(script), args, script, this) : args) }
  }
  const texts = (table: Record<string, string>, options: unknown) => {
    if (!options || typeof options !== 'object') return options
    const out = { ...options } as Record<string, unknown>
    for (const key of ['hasText', 'hasNotText'] as const) if (out[key]) out[key] = either(table, out[key] as string)
    return out
  }
  each('locator', (table, [what, options]) => [typeof what === 'string' && !what.startsWith('internal:') ? what.replace(/\[(alt|title|aria-label)="([^"]*)"\]/g, (one, name: string, value: string) => { const own = value.split(' ').map((w) => table[w.toLowerCase()] ?? w); return own.join() === value.split(' ').join() ? one : `:is(${one},[${name}="${own.join(' ')}"],[${name}="${own.join('')}"])` }) : what, texts(table, options)])
  each('filter', (table, [options]) => [texts(table, options)])
  each('fill', (_, [text, ...more], script, self) => [written(script, text as string, String(self)), ...more])
  for (const name of ['getByText', 'getByLabel', 'getByPlaceholder', 'getByTitle', 'getByAltText']) each(name, (table, [text, options]) => [either(table, text as string, Boolean((options as { exact?: boolean } | undefined)?.exact))])
  each('getByRole', (table, [role, options]) => { const o = options as { name?: string | RegExp; exact?: boolean } | undefined; return [role, o?.name === undefined ? o : { ...o, name: either(table, o.name, o.exact), exact: undefined }] })
}

/** From now on this page hears the hub in that script. Before anything is opened on it. */
export async function speakIn(p: Page, script: Script) {
  const table = tableOf(script)
  speaks.set(p, script)
  teach(Object.getPrototypeOf(p) as object, (self) => self as Page)
  teach(Object.getPrototypeOf(p.locator('body')) as object, (self) => (self as Locator).page())
  await p.addInitScript(translate, { table, gap: SCRIPTS[script].gap })
}

/** What went wrong with a name or a word of the hub, as it is drawn now. */
export type Wrong = {
  /** `order`: its letters, or what stands beside it, are not in the order they are read in. `start`: an ellipsis took its first letters.
   *  `side`: it stands far from its icon, at the right end of its place.
   *  `marks`: the letters are higher or lower than the box that cuts them. `half`: a part of one sign. `over`: words over words. `out`: past the edge, with no ellipsis. */
  rule: 'order' | 'start' | 'side' | 'marks' | 'half' | 'over' | 'out'; what: string; words: string; by: number; note: string; box: [number, number, number, number]
}
/** Runs in the page. */
const readPage = (): Wrong[] => {
  const said = (window as unknown as { said?: Set<string> }).said ?? new Set<string>(), found: Wrong[] = []
  const RTL = /[\u0590-\u08ff\ufb1d-\ufdff\ufe70-\ufefc]/, OTHER = /[^\x00-\x7f\u2010-\u2027\u00b7\u22c5\u2190-\u21ff\u2500-\u25ff]/
  // Not drawn as text, code, what a program wrote, the pictures two people compare, and what the hub says of itself.
  const LEAVES = '.visually-hidden, .xterm, iframe, script, style, noscript, template, [inert], .katex, textarea, code, pre, .settings-health-row, .welcome-text, .log-text, .tm-record-what, .dock-glyph'
  const LINED = '.markdown, .dock-text, .what, .queue-text, .vcard-text, .cm-text, .reply-text', MESSAGE = '.markdown, .pass-words, .notif-quote, .dock-text, .wsm-text, .voice-transcript'
  const css = (el: Element) => getComputedStyle(el), px = (v: string) => parseFloat(v) || 0, round = (n: number) => Math.round(n * 10) / 10
  const name = (el: Element): string => { const own = [...el.classList].filter((c) => !/\d{3}/.test(c)).slice(0, 2).map((c) => `.${c}`).join(''); if (own) return `${el.localName}${own}`; let up = el.parentElement; while (up && !up.classList.length) up = up.parentElement; return `${up ? `.${up.classList[0]} > ` : ''}${el.localName}` }
  // As direction.ts reads it: a name set apart in a sentence does not turn it, nor does what an agent's question begins with.
  const first = (text: string) => { if (/^(~|[a-z]:)?[/\\]\S+$/i.test(text.trim())) return 'ltr'; const words = text.replace(/^\*{0,2}Question:/, ''); for (const c of [...words.replace(/[\u2066-\u2068][^\u2069]*\u2069/g, ''), ...words]) { if (RTL.test(c)) return 'rtl'; if (/[\p{L}\u200e]/u.test(c)) return 'ltr' } return null }
  /** What has a direction of its own around it, inside its block. */
  const apart = (el: Element, block: Element) => { const own = el.closest('bdi, [dir]'); return own && block !== own && block.contains(own) ? own : null }
  /** Its words without its code, which is no language, and the names in it that are pressed. */
  const told = (block: Element) => { const code = [...block.querySelectorAll('code, pre, .mention')].map((one) => one.textContent ?? ''); return code.reduce((all, one) => all.replace(one, ' '), block.textContent ?? '') }
  /** The line of a message it stands in, from that letter of it on: each has its own direction. */
  const lineAt = (node: Text, block: Element, from = 0, alone = true) => {
    // (Its own words, where it is a name that is pressed.)
    const apartFrom = (el: Element, of: Text) => { const one = el.closest('code, pre, .mention'); return one !== null && !(alone && one.matches('.mention') && one.contains(of)) }
    const parts = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    let all = '', at = 0
    for (let n = parts.nextNode(); n; n = parts.nextNode()) { if (n === node) at = all.length + from; all += apartFrom(n.parentElement!, node) ? (n as Text).data.replace(/[^\n]/g, ' ') : (n as Text).data }
    return all.slice(all.lastIndexOf('\n', at - 1) + 1).split('\n')[0]!
  }
  const add = (rule: Wrong['rule'], el: Element, words: string, by: number, note: string, r: DOMRect) => found.push({ rule, what: name(el), words: words.slice(0, 80), by: round(by), note, box: [round(r.x), round(r.y), round(r.width), round(r.height)] })
  const pen = document.createElement('canvas').getContext('2d')!
  const trial = document.createElement('span')
  trial.dir = 'auto'; trial.style.cssText = 'position:fixed;left:0;top:0;white-space:pre;visibility:hidden;pointer-events:none'
  const blockOf = (el: Element) => { let up: Element | null = el; while (up && /^(inline|contents|ruby)/.test(css(up).display) && css(up).display !== 'inline-block' && css(up).display !== 'inline-flex') up = up.parentElement; return up ?? document.body }
  const spot = (node: Text, i: number, n = 1) => { const range = document.createRange(); range.setStart(node, i); range.setEnd(node, i + n); return range.getBoundingClientRect() }
  /** The letters from left to right, by their number; those with no width of their own left out. */
  const drawn = (node: Text, from: number, to: number) => { const at: Array<[number, number]> = []; for (let i = from; i < to; i++) { const r = spot(node, i); if (r.width > 0.4 && node.data[i] !== ' ') at.push([i - from, (r.left + r.right) / 2]) } return at.sort((a, b) => a[1] - b[1]).map(([i]) => i) }
  const lines = (r: DOMRect[]) => { const tops: number[] = []; for (const one of r) if (one.width > 1 && !tops.some((t) => Math.abs(t - one.top) < one.height / 2)) tops.push(one.top); return tops.length }
  const all: Array<{ node: Text; el: Element; r: DOMRect; from: number; to: number; words: string }> = []
  const plain: Array<{ el: Element; r: DOMRect; words: string }> = []
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT)
  const longest = [...said].sort((a, b) => b.length - a.length)
  // The first letter of a name, in a circle: whole, unless every name that begins so begins with a longer sign.
  const signs = new Intl.Segmenter(), half = (one: string) => { const those = longest.filter((whole) => whole.startsWith(one)); return those.length > 0 && those.every((whole) => [...signs.segment(whole)][0]!.segment.length > one.length) }
  for (let n = walker.nextNode(); n; n = walker.nextNode()) {
    const node = n as Text, el = node.parentElement!, words = node.data.trim()
    if (!words || el.closest(LEAVES) || !el.checkVisibility({ visibilityProperty: true, opacityProperty: true, contentVisibilityAuto: true })) continue
    const range = document.createRange()
    range.selectNodeContents(node)
    const r = range.getBoundingClientRect()
    if (r.width < 1 || r.bottom < 0 || r.top > innerHeight || r.right < 0 || r.left > innerWidth) continue
    // As much of it as is seen on its line.
    let seen = r
    for (let up: Element | null = el, n = 0; up && n < 3; up = up.parentElement, n++) if (css(up).overflowX !== 'visible') { const box = up.getBoundingClientRect(), left = Math.max(seen.left, box.left), right = Math.min(seen.right, box.right); seen = new DOMRect(left, seen.top, Math.max(0, right - left), seen.height) }
    plain.push({ el, r: seen, words })
    if (!OTHER.test(words)) continue
    let part = said.has(words) ? words : longest.find((one) => one.length > 1 && node.data.includes(one)) ?? words, from = node.data.indexOf(part)
    // Only a word of it is known by itself: all that runs from right to left.
    if (!said.has(words) && RTL.test(part)) { const [a, z] = [node.data.search(RTL), node.data.length - [...node.data].reverse().join('').search(RTL)]; if (z - a > part.length * 2 && first(node.data.slice(a, z)) === 'rtl' && !/[\u2066-\u2068]/.test(node.data)) { part = node.data.slice(a, z); from = a } }
    all.push({ node, el, r, from, to: from + part.length, words: part })
  }
  for (const { node, el, r, from, to, words } of all) {
    const range = document.createRange()
    range.setStart(node, from); range.setEnd(node, to)
    const rects = [...range.getClientRects()], one = lines(rects) <= 1, s = css(el), block = blockOf(el), b = css(block)
    const auto = (x: CSSStyleDeclaration) => x.unicodeBidi === 'plaintext'
    // Its own letters, as they stand by themselves.
    if (RTL.test(words) && one && words.length <= 90) {
      trial.style.font = s.font; trial.style.letterSpacing = s.letterSpacing; trial.style.textTransform = s.textTransform; trial.style.fontFeatureSettings = s.fontFeatureSettings
      // In a message its words are read in the order of their line, also where a long one is in pieces (`lineOf` in text.ts).
      trial.dir = (el.closest(LINED) ? first(lineAt(node, apart(el, block) ?? block, from)) : first(words)) ?? 'auto'
      trial.textContent = words
      document.body.append(trial)
      const should = drawn(trial.firstChild as Text, 0, words.length)
      trial.remove()
      const is = drawn(node, from, to)
      // WebKit measures the letter after a sign that sets apart (U+2067) in the middle of the word, where it is not drawn.
      if (navigator.vendor.startsWith('Apple')) for (const list of [is, should]) { const at = list.indexOf(Math.min(...list)); list.splice(at, 1) }
      // (A stop or a bracket at its end goes with what comes after it on the line.)
      const ends = words.search(/[^\p{L}\p{N}\p{M}]*$/u), begins = words.search(/[\p{L}\p{N}]/u), own = (list: number[]) => list.filter((i) => i >= begins && i < ends).join()
      if (own(is) !== own(should) && is.length === should.length) add('order', el, words, 0, `letters ${is.slice(0, 6).join(' ')}… not ${should.slice(0, 6).join(' ')}…`, r)
    } else if (RTL.test(words) && !one && first(words) === 'rtl' && b.direction === 'ltr' && !auto(b) && !apart(el, block) && first(told(block)) === 'rtl') add('order', el, words, 0, 'a paragraph from left to right', r)
    // On two lines of a sentence it still has to be one: set apart, or its English part takes the sentence's order.
    else if (RTL.test(words) && !one && said.has(words) && first(words) === 'rtl' && !block.matches('[dir="auto"]') && /[A-Za-z]|\d$/.test(words) && b.direction === 'ltr' && !auto(b) && !apart(el, block) && !/[\u2066-\u2068]/.test(node.data)) add('order', el, words, 0, 'in a sentence and not set apart', r)
    // A name stays at what it is the name of: only a message, and what is written, begins on the right.
    if (RTL.test(words) && one && first(words) === 'rtl' && !el.closest(`${MESSAGE}, input`) && /^(left|start|-webkit-auto|justify)$/.test(b.textAlign) && !/center|right|end|between|around/.test(b.justifyContent)) {
      const box = block.getBoundingClientRect(), end = box.right - px(b.paddingRight) - px(b.borderRightWidth), begin = box.left + px(b.paddingLeft) + px(b.borderLeftWidth), row = range.getBoundingClientRect()
      if ((block.textContent ?? '').trim() === words && end - row.right < 2 && row.left - begin > 12) add('side', el, words, row.left - begin, 'at the right of its place', r)
    }
    // What is written beside it in the same node: before it stands before it.
    if (RTL.test(words) && one) {
      const own = apart(el, block), ltr = (own ? css(own) : b).direction === 'ltr' && !(auto(b) && first(told(block)) === 'rtl'), whole = range.getBoundingClientRect()
      for (const [a, z, before] of [[0, from, true], [to, node.data.length, false]] as const) {
        const text = node.data.slice(a, z)
        if (!text.trim()) continue
        const i = before ? a + text.trimEnd().length - 1 : a + text.length - text.trimStart().length, at = spot(node, i)
        // (In what one person wrote, letters on both sides of the seam that run the other way than the line are one run, and go on
        // in their own way. A name in a sentence of the app's is no such: it stays whole.)
        const near = [...node.data.slice(from, to)].filter((c) => /\p{L}/u.test(c)).at(before ? 0 : -1), beside = [...text].filter((c) => /\p{L}/u.test(c)).at(before ? -1 : 0)
        const run = near && beside && el.closest(`${LINED}, .step-line em`) && RTL.test(near) === RTL.test(beside) && RTL.test(near) === ltr, seam = run ? spot(node, before ? node.data.indexOf(near, from) : node.data.lastIndexOf(near, to - 1)) : whole
        if (at.width > 0.4 && Math.abs(at.top - whole.top) < at.height / 2 && (before === (run ? !ltr : ltr) ? at.left > seam.left + 1 : at.right < seam.right - 1)) add('order', el, node.data, 0, `“${text.trim()}” stands on the other side`, r)
      }
    }
    // The box that cuts it: the first letters stay, and so do the marks above and below.
    for (let up: Element | null = el, inside = true, own = true; up && up !== document.documentElement && inside; up = up.parentElement) {
      const u = css(up)
      if (u.position === 'fixed') inside = false
      if (u.overflowX === 'visible' && u.overflowY === 'visible') continue
      const h = up as HTMLElement, box = up.getBoundingClientRect(), left = box.left + h.clientLeft, right = left + h.clientWidth, top = box.top + h.clientTop, bottom = top + h.clientHeight
      const moves = (way: 'x' | 'y') => /auto|scroll/.test(way === 'x' ? u.overflowX : u.overflowY)
      if (u.overflowX !== 'visible' && !moves('x') && up.scrollWidth > up.clientWidth + 1 && one) {
        const start = spot(node, from), whole = range.getBoundingClientRect(), gone = Math.max(left - start.left, start.right - right)
        const seen = (x: DOMRect) => Math.max(0, Math.min(x.right, right) - Math.max(x.left, left))
        // (A long line is in pieces, `lineOf` in text.ts: the first letters of a later one may be past the "…".)
        if (start.width > 0.4 && gone > 1.5 && node.previousSibling?.nodeType !== 3 && seen(whole) - seen(start) > 4) add('start', el, words, gone, `cut by ${name(up)}`, r)
        if (u.textOverflow !== 'ellipsis' && (whole.right > right + 1.5 || whole.left < left - 1.5) && ![...h.querySelectorAll('*')].some((x) => x.contains(node) && css(x).textOverflow === 'ellipsis')) add('out', el, words, Math.max(whole.right - right, left - whole.left), `cut by ${name(up)} without an ellipsis`, r)
      }
      // Only the box of these lines themselves: what a list or a sheet cuts at its foot is scrolled to.
      const lined = own && u.overflowY !== 'visible' && !(moves('y') && up.scrollHeight > up.clientHeight + 1) && up.clientHeight < 5 * (px(s.lineHeight) || px(s.fontSize) * 1.4)
      if (u.overflowY !== 'visible') own = false
      if (lined) {
        pen.font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`
        const shown = s.textTransform === 'uppercase' ? words.toUpperCase() : words, m = pen.measureText(shown), rows = rects.filter((x) => x.width > 1)
        const upper = rows.reduce((a, x) => Math.min(a, x.top), Infinity), lower = rows.reduce((a, x) => Math.max(a, x.top), -Infinity), base = Math.round(m.fontBoundingBoxAscent)
        const inkTop = upper + base - m.actualBoundingBoxAscent, inkBottom = lower + base + m.actualBoundingBoxDescent
        if (upper < Infinity && lower < bottom && upper > top - 8) {
          if (inkTop < top - 0.7) add('marks', el, words, top - inkTop, `above, cut by ${name(up)} (${s.fontSize}/${s.lineHeight})`, r)
          if (inkBottom > bottom + 0.7) add('marks', el, words, inkBottom - bottom, `below, cut by ${name(up)} (${s.fontSize}/${s.lineHeight})`, r)
        }
      }
    }
    if (/[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]|\u200d$|^\p{M}/u.test(node.data.trim()) || node.data.trim().length <= 8 && !said.has(node.data.trim()) && half(node.data.trim())) add('half', el, node.data.trim(), 0, 'a part of one sign', r)
  }
  // Two that stand beside each other on one line, one of them a name from right to left.
  const byNode = new Map(all.map((one) => [one.node as Node, one])), blocks = new Set(all.filter((one) => RTL.test(one.words)).map((one) => blockOf(one.el)))
  for (const block of blocks) {
    if (/flex|grid/.test(css(block).display)) continue
    const nodes: Text[] = [], inside = document.createTreeWalker(block, NodeFilter.SHOW_TEXT)
    for (let n = inside.nextNode(); n; n = inside.nextNode()) if ((n as Text).data.trim() && blockOf(n.parentElement!) === block && n.parentElement!.checkVisibility()) nodes.push(n as Text)
    const b = css(block), own = nodes[0] && apart(nodes[0].parentElement!, block), whole = own && nodes.every((n) => own.contains(n)) ? css(own) : b
    const lined = b.unicodeBidi === 'plaintext', rtl = whole.direction === 'rtl' || lined && first(told(block)) === 'rtl'
    if (rtl && !block.querySelector('.today-tag') && nodes.some((n) => !byNode.has(n) && /[A-Za-z]{2}/.test(n.data)) && !block.closest(LINED)) add('order', block, block.textContent ?? '', 0, 'the app’s own words from right to left', block.getBoundingClientRect())
    nodes.forEach((n, i) => {
      const next = nodes[i + 1]
      if (!next || !(byNode.has(n) || byNode.has(next))) return
      const rect = (x: Text) => { const range = document.createRange(); range.selectNodeContents(x); return [...range.getClientRects()].filter((one) => one.width > 0.5) }
      const a = rect(n), z = rect(next)
      if (lines([...a, ...z]) > 1 || !a.length || !z.length) return
      // In a message two words of one kind run on as one, also where the line runs the other way.
      const last = [...n.data].reverse().find((c) => /[\p{L}\u2069]/u.test(c)), begins = [...next.data].find((c) => /[\p{L}\u2066\u2067]/u.test(c))
      if (block.closest(LINED) && last && begins && RTL.test(last) === RTL.test(begins)) return
      // A name that is set apart goes with the words before it: with English ones in an Arabic line it stands at their right.
      const turns = first(lineAt(n, block, n.data.length - n.data.trimStart().length, false)) === 'rtl', beside = apart(next.parentElement!, block) ? last : apart(n.parentElement!, block) ? begins : undefined
      if (block.closest(LINED) && beside && RTL.test(beside) !== turns) return
      const [al, ar, zl, zr] = [Math.min(...a.map((x) => x.left)), Math.max(...a.map((x) => x.right)), Math.min(...z.map((x) => x.left)), Math.max(...z.map((x) => x.right))]
      // Without a letter in either there is no order to read.
      if (!/\p{L}/u.test(n.data) && !/\p{L}/u.test(next.data)) return
      // Two in one name that is set apart, two emoji of it, stand as the name does.
      let name: Element | null = n.parentElement
      while (name && name !== block && !/isolate|plaintext/.test(css(name).unicodeBidi)) name = name.parentElement
      if ((name && name !== block && name.contains(next) ? css(name).direction === 'rtl' : lined ? turns : rtl) ? zr > al + 1.5 : zl < ar - 1.5) add('order', block, `${n.data} | ${next.data}`, 0, 'what comes after it stands before it', block.getBoundingClientRect())
    })
  }
  /** Not under another layer: a list behind a chat, a chat behind a dialog. */
  const seen = ({ el, r }: { el: Element; r: DOMRect }) => { const top = document.elementFromPoint((Math.max(0, r.left) + Math.min(innerWidth, r.right)) / 2, (Math.max(0, r.top) + Math.min(innerHeight, r.bottom)) / 2); return Boolean(top && (top === el || top.contains(el) || el.contains(top)) && top !== document.body && top !== document.documentElement) }
  for (let i = 0; i < plain.length; i++) for (let j = i + 1; j < plain.length; j++) {
    const a = plain[i]!, z = plain[j]!, w = Math.min(a.r.right, z.r.right) - Math.max(a.r.left, z.r.left), h = Math.min(a.r.bottom, z.r.bottom) - Math.max(a.r.top, z.r.top)
    if (w < 3 || h < 5 || a.el.contains(z.el) || z.el.contains(a.el) || !(OTHER.test(a.words) || OTHER.test(z.words))) continue
    const x = Math.max(a.r.left, z.r.left) + w / 2, y = Math.max(a.r.top, z.r.top) + h / 2, hits = document.elementsFromPoint(x, y)
    // Not through what covers one of them, as a panel over the chat does.
    const low = Math.max(hits.indexOf(a.el), hits.indexOf(z.el)), covered = hits.slice(0, low).some((el) => !el.contains(hits[low]!) && !/^(rgba\(.*, 0(\.\d+)?\)|transparent)$/.test(css(el).backgroundColor))
    if (hits.includes(a.el) && hits.includes(z.el) && !covered && seen(a) && seen(z)) add('over', a.el, `${a.words} | ${z.words}`, w, `over ${name(z.el)}`, a.r)
  }
  return found
}
export const readScripts = (p: Page) => p.evaluate(readPage)
