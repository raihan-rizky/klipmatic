import {createHash} from 'node:crypto'
import {createServer} from 'node:http'
import {mkdir,readFile,writeFile,rename} from 'node:fs/promises'
import {execFileSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'
import puppeteer from 'puppeteer-core'
import {root,catalog,compose} from './catalog.mjs'

const args=process.argv.slice(2)
const missingOnly=args.includes('--missing')
const names=args.filter(arg=>arg!=='--missing')
const wanted=names.length?new Set(names):null
const manifestURL=new URL('packages/hyperframes/assets/style-examples.json',root)
const manifest=JSON.parse(await readFile(manifestURL,'utf8').catch(e=>{if(e.code==='ENOENT')return '{}';throw e}))
const matches=[...catalog].filter(([id,{recipe}])=>!wanted||wanted.has(id)||wanted.has(recipe.id))
if(wanted&&matches.length!==wanted.size) throw Error('Unknown catalog selection')
const selected=matches.filter(([id])=>!missingOnly||!manifest[id])
const bundle=execFileSync(process.env.BUN_BIN||'bun',['build',fileURLToPath(new URL('./browser-render.js',import.meta.url)),'--target=browser'],{cwd:fileURLToPath(root),maxBuffer:24*1024*1024})
const fonts=JSON.parse(await readFile(new URL('packages/hyperframes/assets/fonts.json',root),'utf8'))
const server=createServer(async(req,res)=>{
  try{
    if(req.url==='/draw.js'){res.writeHead(200,{'Content-Type':'text/javascript'});res.end(bundle);return}
    const font=fonts.find(f=>req.url==='/hyperframes-fonts/'+f.path.slice(6))
    if(font){res.writeHead(200,{'Content-Type':'font/woff2'});res.end(await readFile(new URL('packages/hyperframes/assets/'+font.path,root)));return}
    if(req.url!=='/'){res.writeHead(404);res.end();return}
    res.writeHead(200,{'Content-Type':'text/html'})
    res.end('<!doctype html><meta charset="utf-8"><script type="module" src="/draw.js"></script>')
  }catch(e){res.writeHead(500);res.end(e.message)}
})
await new Promise(resolve=>server.listen(0,'127.0.0.1',resolve))
let browser
try{
  browser=await puppeteer.launch({executablePath:process.env.CHROME_PATH||(process.platform==='win32'?'C:/Program Files/Google/Chrome/Application/chrome.exe':'/usr/bin/google-chrome'),headless:true,args:['--disable-background-timer-throttling','--disable-renderer-backgrounding']})
  const page=await browser.newPage()
  page.on('pageerror',e=>console.error(e.message))
  await page.goto('http://127.0.0.1:'+server.address().port)
  await page.waitForFunction(()=>typeof globalThis.renderStyleExample==='function')
  const art=new Map()
  for(const [id,entry] of selected){
    const {assets,document}=compose(entry)
    for(const plate of Object.values(assets)){
      for(const [,slug] of plate.svg.matchAll(/href="fluent:([a-z0-9-]+)"/g)){
        if(!art.has(slug)) art.set(slug,(await readFile(new URL('./artwork/'+slug+'.png',import.meta.url))).toString('base64'))
      }
      plate.svg=plate.svg.replace(/href="fluent:([a-z0-9-]+)"/g,(_,slug)=>'href="data:image/png;base64,'+art.get(slug)+'"')
    }
    const {frame,description}=entry.recipe
    const result=await page.evaluate(input=>globalThis.renderStyleExample(input),{assets,document,frame})
    const clip=Buffer.from(result.clip.split(',')[1],'base64'),poster=Buffer.from(result.poster.split(',')[1],'base64')
    const rev=createHash('sha256').update(clip).update(poster).digest('hex').slice(0,12)
    const prefix='/style-examples/'+id+'/', directory=new URL('apps/web/public'+prefix,root)
    await mkdir(directory,{recursive:true})
    await writeFile(new URL(rev+'.mp4',directory),clip)
    await writeFile(new URL(rev+'.webp',directory),poster)
    manifest[id]={clip:prefix+rev+'.mp4',poster:prefix+rev+'.webp',description,frame}
    const tmp=new URL(manifestURL.href+'.part')
    await writeFile(tmp,JSON.stringify(Object.fromEntries(Object.entries(manifest).sort(([a],[b])=>a.localeCompare(b))),null,2)+'\n')
    await rename(tmp,manifestURL)
    console.log(id,clip.length,poster.length)
  }
}finally{await browser?.close();server.close()}
