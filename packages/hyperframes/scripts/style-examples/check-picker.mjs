// Run against a fresh local editor, or the released public editor, using a temporary
// browser profile. Selecting and applying a style edits the blank browser draft.
import assert from 'node:assert/strict'
import {readFile} from 'node:fs/promises'
import puppeteer from 'puppeteer-core'
const root=new URL('../../../../',import.meta.url)
const {profiles}=JSON.parse(await readFile(new URL('packages/hyperframes/assets/luna-profiles.json',root),'utf8'))

const origin=new URL(process.argv[2]).origin
const all=process.argv.includes('--all'), errors=process.argv.includes('--errors')
const manifest=JSON.parse(await readFile(new URL('packages/hyperframes/assets/style-examples.json',root),'utf8'))
const launch=()=>puppeteer.launch({executablePath:process.env.CHROME_PATH||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'/usr/bin/google-chrome'),
  headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding','--disable-backgrounding-occluded-windows']})
function findButton(name) {
  const root=document.querySelector('[role="dialog"]') ?? document
  return [...root.querySelectorAll('button')].find(button=>{
    const label=button.textContent.trim()
    return !button.disabled && button.getClientRects().length &&
      (button.getAttribute('aria-label')===name || label===name || (name==='Style ·' && label.startsWith(name)))
  })
}
const waitForButton=(page,name)=>page.waitForFunction(findButton,{},name)
async function click(page,name,input='pointer') {
  const handle=await waitForButton(page,name)
  const element=handle.asElement()
  try {
    if(input==='keyboard'){
      await element.focus()
      await page.keyboard.press('Enter')
    }else if(page.viewport()?.hasTouch) await element.tap()
    else await element.click()
  }finally{await handle.dispose()}
}
async function openGallery(page) {
  await click(page,'Style ·')
  await page.waitForSelector('[role="dialog"] #starter-search',{visible:true})
}
async function choose(page,profile){
  await page.focus('#starter-search')
  await page.keyboard.down('Control');await page.keyboard.press('a');await page.keyboard.up('Control')
  await page.keyboard.sendCharacter(profile.sourceName)
  await click(page,'Pilih '+profile.name)
  await page.waitForFunction(({poster,width,height})=>[...document.querySelectorAll('aside img')].some(im=>
    new URL(im.src).pathname===poster&&im.naturalWidth===width&&im.naturalHeight===height),{},manifest[profile.id])
  assert.equal(await page.$eval('aside a',a=>a.href),profile.sourceUrl)
  assert.equal(await page.$('aside video'),null)
}
async function exercise(selected,mobile){
  const browser=await launch()
  const page=await browser.newPage()
  let expected='',expectedPoster='',unexpected=[],played=0
  const pageErrors=[]
  page.on('pageerror',e=>pageErrors.push(e.message.slice(0,175)))
  if(mobile) await page.setViewport({width:390,height:844,deviceScaleFactor:1,isMobile:true,hasTouch:true})
  else await page.setViewport({width:1280,height:900,deviceScaleFactor:1})
  await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}])
  await page.setCacheEnabled(false)
  const cdp=await page.createCDPSession()
  page.on('request',request=>{
    const path=new URL(request.url()).pathname
    if(!path.startsWith('/style-examples/')) return
    if(path.endsWith('.mp4')&&path!==expected) unexpected.push(path)
    if(path.endsWith('.webp')&&path!==expectedPoster) unexpected.push(path)
  })
  try{
    await page.goto(origin+'/editor',{waitUntil:'networkidle2',timeout:120000})
    // The blank editor renders the toolbar on the server before attaching its controls.
    await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent==='Layer styles'&&!b.disabled) ||
      performance.getEntriesByType('resource').some(e=>e.name.startsWith(location.origin+'/api/generation')))
    await openGallery(page)
    for(const profile of selected){
      expected=''
      expectedPoster=manifest[profile.id].poster
      const filter='section[aria-label="Gaya animasi 2D"] select'
      if(!played&&profile.sourceId) await page.select(filter,profile.category)
      await choose(page,profile)
      if(!played&&profile.sourceId) await page.select(filter,'')
      expected=manifest[profile.id].clip
      const input=!played&&!mobile?'keyboard':'pointer'
      if(errors&&!mobile&&!played){
        await cdp.send('Network.enable')
        await cdp.send('Network.setBlockedURLs',{urls:[origin+expected]})
        await click(page,'Putar contoh',input)
        await waitForButton(page,'Coba lagi')
        await cdp.send('Network.setBlockedURLs',{urls:[]})
        await click(page,'Coba lagi')
      }else await click(page,'Putar contoh',input)
      await page.waitForFunction(url=>{const v=document.querySelector('[role="dialog"] aside video');return v?.currentSrc&&new URL(v.currentSrc).pathname===url&&v.currentTime>0&&v.readyState>=2}, {},expected)
      const metadata=await page.$eval('aside video',v=>({w:v.videoWidth,h:v.videoHeight,d:v.duration,m:v.muted,inline:v.playsInline,display:v.getBoundingClientRect().width,displayHeight:v.getBoundingClientRect().height}))
      const example=manifest[profile.id]
      assert.ok(metadata.w===example.width&&metadata.h===example.height&&Math.abs(metadata.d-example.durationMs/1000)<.02
        &&metadata.m&&metadata.inline&&metadata.display>280&&Math.abs(metadata.display/metadata.displayHeight-metadata.w/metadata.h)<.02,JSON.stringify(metadata))
      if(!played){
        await click(page,'Jeda');await click(page,'Lanjutkan')
      }
      await waitForButton(page,'Putar ulang')
      if(!played){
        await click(page,'Putar ulang')
        await page.waitForFunction(()=>{const v=document.querySelector('aside video');return v&&!v.paused&&v.currentTime>0&&v.currentTime<2})
      }
      await click(page,'Apply '+profile.name)
      await page.waitForSelector('[role="dialog"]',{hidden:true})
      await openGallery(page)
      await page.waitForFunction(url=>[...document.querySelectorAll('aside img')].some(im=>new URL(im.src).pathname===url),{},example.poster)
      played++
      if(played%12===0)console.log((mobile?'mobile':'desktop'),played,'played')
    }
    assert.deepEqual(unexpected,[])
    await page.keyboard.press('Escape')
    await page.waitForFunction(()=>!document.querySelector('[role=dialog]'))
    console.log((mobile?'mobile':'desktop'),played,'complete playbacks, pause, replay, Apply and reopen passed')
  }catch(error){
    const state=await page.evaluate(()=>({
      dialog:document.querySelector('[role="dialog"] h3')?.textContent,
      controls:[...document.querySelectorAll('aside button')].filter(b=>b.getClientRects().length).map(b=>b.textContent.trim()).slice(-5),
      video:document.querySelector('aside video')?.readyState,
      interactive:[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Layer styles')?.disabled===false
    }))
    throw new Error((mobile?'Mobile':'Desktop')+' picker at '+(selected[played]?.name??'reopen')+' after '+played+' clips: '+error.message+' '+JSON.stringify({state,pageErrors}),{cause:error})
  }finally{await browser.close()}
}
const list=profiles.filter(p=>manifest[p.id]&&(all||['animation-diagram','editorial-cutout','before-after-ux-slider','bento-keynote','receipt-expose-scroll','machine-cutaway-3d'].includes(p.sourceId??p.id)))
const mid=Math.ceil(list.length/2)
await Promise.all([exercise(list.slice(0,mid),false),exercise(list.slice(mid),true)])
