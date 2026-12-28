// What the pictures show. The names in them are made up and the same in all of them: Sam, and the computer Studio.

import { Icon } from '../icons.tsx'
import { Grow, Face, Says, Tag, Works, Box, Hold } from './parts.tsx'
import { MORE } from './scenes-more.tsx'
import type { Scene } from './Scene.tsx'

// The four ways to write to an agent at work are one picture, by the way it goes.
const NEXT = { queue: 'Then update the readme', add: 'Skip the slow ones', fork: 'What does this test do?' } as const
const AFTER = { queue: ['queue', 'Queued'], add: ['into', 'After this step'], fork: ['branch', 'Fork'] } as const
function sending(way: keyof typeof NEXT): Scene {
  const Draw: Scene['Draw'] = ({ n, device }) => {
    const touch = device === 'touch', sent = n >= 5, open = way === 'queue' && n === 7, over = n >= 9
    return (
      <div className="hs-chat">
        <div className="hs-list long">
          <Says bot>The page is live, and the old one leads to it.</Says>
          <Says>Good. Now speed up the tests</Says>
          <Says bot>One hub for all of them would do. Trying that now.</Says>
          <Grow on={over && way === 'queue'}><Says bot>Done. The tests take 40 seconds now.</Says></Grow>
          <Grow on={sent}><Says tag={<Tag icon={AFTER[way][0]}>{over && way === 'queue' ? 'Started' : AFTER[way][1]}</Tag>}>{NEXT[way]}</Says></Grow>
          <Grow on={n >= 8 && way === 'add'}><Says bot>Right, I leave those out.</Says></Grow>
          <Grow on={n >= 8 && way === 'fork'}><div className="hs-thread"><Icon name="threadCrumb" size={14} /><b>What does this test do?</b><small>It checks that a hub starts twice.</small></div></Grow>
        </div>
        <div className="hs-foot">
          <div className="hs-waits" data-on={open || undefined}><b>Queue</b><p><Icon name="queue" size={14} />{NEXT.queue}<Icon name="moveFirst" size={14} /><Icon name="close" size={14} /></p></div>
          <Works count={way === 'queue' && sent && !over ? 1 : 0} />
          <Box text={NEXT[way]} typed={n >= 1 && n < 5} device={device} ways over={!touch && (n === 3 || n === 4) ? way : null} />
        </div>
        {touch && <Hold on={n === 3 || n === 4} over={n === 4 ? way : null} />}
      </div>
    )
  }
  const beats = (touch: boolean) => [
    { stay: 900, step: 0, at: 'box' }, { stay: 1700, step: 0, at: 'box', press: true as const }, { stay: 500, step: 0 },
    { stay: 900, step: 1, at: touch ? 'send' : way, ...(touch && { press: true as const }) }, { stay: touch ? 1000 : 500, step: 1, at: way, press: true as const }, { stay: 1300, step: 1 },
    ...(way === 'queue' ? [{ stay: 900, step: 2, at: 'count' }, { stay: 1900, step: 2, at: 'count', press: true as const }, { stay: 500, step: 2 }, { stay: 2600, step: 2 }] : [{ stay: 300, step: 1 }, { stay: 300, step: way === 'fork' ? 2 : 1 }, { stay: 2800, step: way === 'fork' ? 2 : 1 }]),
  ]
  return { beats: { computer: beats(false), touch: beats(true) }, rest: way === 'queue' ? 6 : 8, Draw }
}

const LOUD = ['Is the shop ready?', 'Nearly. The cart still needs your word on shipping.']
const talk: Scene = {
  beats: [{ stay: 1300, step: 0, at: 'talk', press: true }, { stay: 700, step: 1 }, { stay: 2200, step: 1 }, { stay: 1200, step: 1 }, { stay: 3000, step: 1 }, { stay: 2400, step: 2 }],
  rest: 4,
  Draw: ({ n }) => {
    const mine = n === 2 || n === 5, says = n === 0 ? '' : mine || n === 1 ? 'Listening' : n === 3 ? 'Working' : 'Speaking'
    return (
      <div className="hs-chat">
        <div className="hs-head"><Icon name="threadCrumb" size={15} /><b>Open the shop</b><i data-at="talk" data-on={n > 0 || undefined}><Icon name="headphones" size={18} /></i></div>
        <div className="hs-talk" data-on={n > 0 || undefined} data-mine={mine || undefined} data-loud={mine || n === 4 || undefined}>
          <div className="hs-voice"><i /><i /><i /><Face bot /><i /><i /><i /></div>
          <small>{says}</small>
          <p>{n === 5 ? 'Free over fifty, tell them.' : n === 2 || n === 3 ? LOUD[0] : n === 4 ? LOUD[1] : ''}</p>
        </div>
      </div>
    )
  },
}

const ROWS = [['Oak table', '4', '€ 320'], ['Desk lamp', '11', '€ 48'], ['Wool rug', '2', '€ 140']]
const CHART = [0.42, 0.5, 0.38, 0.62, 0.7, 0.58, 0.82, 0.76, 0.94]
const pages: Scene = {
  beats: [{ stay: 800, step: 0, at: 'box' }, { stay: 1900, step: 0, at: 'box', press: true }, { stay: 1300, step: 0 }, { stay: 900, step: 1, at: 'open', press: true }, { stay: 2600, step: 1 }, { stay: 2000, step: 2, at: 'box', press: true }, { stay: 1000, step: 2 }, { stay: 3000, step: 2 }],
  rest: 4,
  Draw: ({ n, device }) => {
    const again = n >= 7, there = device === 'touch' ? n === 4 || again : n >= 4
    return (
      <div className="hs-split" data-on={there || undefined}>
        <div className="hs-chat">
          <div className="hs-list">
            <Says bot>The three best sellers are in.</Says>
            <Grow on={n >= 2}><Says>Show me that as a table</Says></Grow>
            <Grow on={n >= 2}><div className="hs-card"><Icon name="sidebar" size={16} /><b>Best sellers</b><span data-at="open">Open</span></div></Grow>
            <Grow on={n >= 6}><Says>The lamp costs 52 now</Says></Grow>
          </div>
          <div className="hs-foot"><Box text={n >= 5 ? 'The lamp costs 52 now' : 'Show me that as a table'} typed={n === 1 || n === 5} device={device} /></div>
        </div>
        <div className="hs-page"><header><Icon name="sidebar" size={14} /><b>Best sellers</b></header>
          <table><tbody>{ROWS.map((r, i) => <tr key={r[0]}><td>{r[0]}</td><td>{r[1]}</td><td data-lit={(i === 1 && again) || undefined}>{i === 1 && again ? '€ 52' : r[2]}</td></tr>)}</tbody></table>
          <div className="hs-bars">{CHART.map((h, i) => <i key={i} style={{ height: `${h * 100}%` }} />)}</div>
        </div>
      </div>
    )
  },
}

const ask: Scene = {
  beats: [{ stay: 800, step: 0, at: 'box' }, { stay: 2000, step: 0, at: 'box', press: true }, { stay: 1100, step: 0 }, { stay: 2000, step: 1 }, { stay: 2200, step: 1 }, { stay: 2600, step: 2, at: 'link' }],
  rest: 4,
  Draw: ({ n, device }) => (
    <div className="hs-chat">
      <div className="hs-list">
        <Says bot>The page is ready but for the prices.</Says>
        <Grow on={n >= 2}><Says>Ask the shop thread for them</Says></Grow>
        <Grow on={n >= 3}><div className="hs-link" data-at="link" data-lit={n >= 5 || undefined}><Icon name="linked" size={14} /><b>Shop</b><span>{n >= 4 ? 'answered: three prices, all with tax' : 'asked: which prices go on the page?'}</span></div></Grow>
        <Grow on={n >= 4}><Says bot>Got them from Shop. The page is complete.</Says></Grow>
      </div>
      <div className="hs-foot"><Box text="Ask the shop thread for them" typed={n === 1} device={device} /></div>
    </div>
  ),
}

export const SCENES: Record<string, Scene> = { ...MORE, queue: sending('queue'), add: sending('add'), fork: sending('fork'), talk, pages, ask }
