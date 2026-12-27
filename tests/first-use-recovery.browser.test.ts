import { afterAll,beforeAll,test,expect } from 'vitest'
import { startFold, type Fold, shots } from './fold-kit.ts'
import { rewriteState } from './helpers.ts'
import path from 'node:path'
let f:Fold
beforeAll(async()=>{f=await startFold()},90000)
afterAll(async()=>{await f?.stop()})
for(const theme of ['vocorum','dark']) {
  test(`offline start recovers to browser pairing and keeps typed fields after expiry ${theme}`,async()=>{
    const p=await f.page('phone',{theme})
    let offline=true
    try {
      await p.route('**/client/auth/status',r=>offline?r.abort():r.fulfill({json:{signedIn:false,open:false}}))
      await p.route('**/client/state',r=>r.fulfill({status:401,json:{error:'Fixture'}}))
      await p.route('**/client/auth/register/options',r=>r.fulfill({status:400,json:{error:'Pairing code expired'}}))
      await p.goto(f.origin)
      await p.locator('.stage[data-tries]').waitFor()
      await p.screenshot({path:path.join(shots,`offline-${theme}.png`)})
      offline=false
      await p.getByRole('button',{name:'Try again'}).click()
      await p.getByRole('button',{name:'Advanced setup'}).click()
      await p.locator('#device-name').fill('Fixture laptop')
      await p.locator('#pairing-code').fill('NOTVALIDXX')
      await p.getByRole('button',{name:'Pair this device'}).click()
      await p.getByRole('alert').filter({hasText:'expired'}).waitFor()
      expect(await p.locator('#device-name').inputValue()).toBe('Fixture laptop')
      expect(await p.locator('#pairing-code').inputValue()).toBe('NOTVALIDXX')
      await p.screenshot({path:path.join(shots,`login-${theme}.png`)})
    }finally{await p.context().close()}
  },25000)
  test(`welcome, cancelled setup and stale outcome cannot replace a new attempt ${theme}`,async()=>{
    const p=await f.page('desktop',{theme})
    const hold=Promise.withResolvers<void>(), entered=Promise.withResolvers<void>()
    let issued=0, expired=false
    try {
      await rewriteState(p,state=>({...state,channels:[],threads:[]}))
      await p.route('**/client/devices/pair',r=>r.fulfill({json:{id:++issued===1?'old':'new',places:1,taken:[],code:issued===1?'FAKEOLD':'FAKENEW',expires_at:Date.now()+60000,qr:'https://fixture.invalid/?h=fixture',hub:null,app_link:null}}))
      const said=(id:string,open:boolean,taken:object[]=[])=>({json:{id,until:Date.now()+60000,places:1,taken,open}})
      await p.route('**/client/codes/*',async r=>{
        if(r.request().method()==='DELETE') await r.fulfill(said('old',false))
        else if(r.request().url().endsWith('/old')){entered.resolve();await hold.promise;await r.fulfill(said('old',false,[{id:'e',name:'Earlier fixture'}]))}
        else await r.fulfill(said('new',!expired))
      })
      await p.goto(f.origin)
      const welcome=p.locator('.welcome-step',{hasText:'Get the Vocorum app'})
      await welcome.waitFor({timeout:2000})
      await p.screenshot({path:path.join(shots,`welcome-${theme}.png`)})
      await welcome.click()
      const add=p.getByRole('button',{name:'Make a code'})
      await p.getByRole('button',{name:'Advanced setup'}).click()
      const name=p.getByLabel('Device name',{exact:true})
      await name.fill('Study')
      await entered.promise
      await p.getByRole('button',{name:'End code'}).click()
      await p.screenshot({path:path.join(shots,`cancel-${theme}.png`)})
      await add.click()
      await p.getByText('FAK ENEW',{exact:true}).waitFor()
      expect(await name.inputValue()).toBe('Study')
      const stale=p.waitForResponse('**/client/codes/old')
      hold.resolve();await (await stale).finished();await p.waitForTimeout(150)
      await p.screenshot({path:path.join(shots,`late-${theme}.png`)})
      expect(await p.getByText('FAK ENEW',{exact:true}).count()).toBe(1)
      expect(await p.getByText(/Earlier fixture was added/).count()).toBe(0)
      expired=true
      await p.getByRole('status').filter({hasText:'expired'}).waitFor()
      await p.screenshot({path:path.join(shots,`expired-${theme}.png`)})
    }finally{hold.resolve();await p.context().close()}
  },30000)
  test(`pins distinguish loading, failure and empty after retry ${theme}`,async()=>{
    const p=await f.page('desktop',{theme}), gate=Promise.withResolvers<void>()
    let fail=true
    try {
      await p.route('**/pins',async r=>{await gate.promise;await r.fulfill(fail?{status:503,json:{error:'Try later'}}:{json:{messages:[]}})})
      await f.go(p,`#/c/${f.demo.thread.id}`)
      await p.locator('.chat-header [aria-label="Pinned Messages"]').click()
      const panel=p.locator('.pins-panel');await panel.waitFor()
      await p.screenshot({path:path.join(shots,`pins-${theme}.png`)})
      await expect.poll(() => panel.getByRole('status',{name:'Loading pinned messages'}).count()).toBe(1)
      expect(await panel.getByText('No pinned messages').count()).toBe(0)
      gate.resolve();await panel.locator('.not-loaded').waitFor()
      fail=false
      await panel.getByRole('button',{name:'Retry'}).click({timeout:2000})
      await panel.getByText('No pinned messages').waitFor()
    }finally{gate.resolve();await p.context().close()}
  },25000)
}
