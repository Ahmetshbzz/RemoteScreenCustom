// Synthetic clipboard only; real browser and panel; no user clipboard touched.
const {webkit}=require('playwright');
const assert=require('node:assert/strict');
const password=require('node:fs').readFileSync(0,'utf8').trim(), sample='Türkçe İı şçğ\n✅';
(async()=>{const browser=await webkit.launch({executablePath:process.env.WEBKIT_PATH});try{
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});const errors=[],posts=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/clipboard',route=>{posts.push(route.request().postDataJSON());return route.fulfill({json:{revision:posts.length,...(posts.at(-1).operation==='paste'?{verified:true}:{text:sample})}});});
 await page.addInitScript(text=>{window.RTCPeerConnection=undefined;Object.defineProperty(navigator,'clipboard',{value:{readText:async()=>text,write:async([item])=>{if(window.rejectClipboard)throw new DOMException('Denied','NotAllowedError');window.copied=await(await item.getType('text/plain')).text();}}});Object.defineProperty(navigator,'userActivation',{value:{get isActive(){return !!window.activeClipboardGesture;}}});Object.defineProperty(navigator,'permissions',{value:{query:async()=>({state:'denied'})}});},sample);
 await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT}/`);await page.fill('#password',password);await page.locator('form').evaluate(el=>el.requestSubmit());await page.waitForFunction(()=>document.querySelector('#frameWait')?.hidden);
 await page.locator('#keyboard').click();await page.locator('#pastePhone').click();await page.locator('.clipNotice').getByText('Metin Mac’teki alana eklendi.').waitFor();assert.deepEqual(posts,[{operation:'paste',text:sample}]);
 await page.locator('#hideKeyboard').click();await page.locator('#settings').click();await page.locator('.settings .shortcuts button:nth-child(2)').click();await page.waitForFunction(()=>window.copied);assert.equal(await page.evaluate(()=>window.copied),sample);assert.equal(posts[1].operation,'selection');
 await page.locator('.settings button[aria-label="Kapat"]').click();
 const clipboardChange=async(revision,active,reject=false)=>page.evaluate(({revision,active,reject})=>{window.activeClipboardGesture=active;window.rejectClipboard=reject;window.copied='';window.dispatchEvent(new CustomEvent('clipboard-change',{detail:{clipboard:revision,available:true}}));},{revision,active,reject});
 await clipboardChange(101,true);await page.waitForFunction(()=>window.copied);assert.equal(posts.at(-1).revision,101);assert.equal(await page.evaluate(()=>window.copied),sample);
 await clipboardChange(102,false);await page.locator('.clipNotice').getByText('iPhone’a kopyala').waitFor();await page.waitForTimeout(100);assert.equal(posts.at(-1).revision,101,'No automatic fetch without activation or permission');
 await clipboardChange(103,true,true);await page.waitForTimeout(200);await page.locator('.clipNotice').getByText('iPhone’a kopyala').waitFor();assert.equal(posts.at(-1).revision,103);
 await page.evaluate(()=>{window.rejectClipboard=false;});await page.locator('.clipNotice').getByText('iPhone’a kopyala').click();await page.waitForFunction(()=>window.copied);assert.equal(await page.evaluate(()=>window.copied),sample);
 assert.deepEqual(errors,[]);console.log('PASS typed clipboard paste, selected copy, active automatic copy, and denied-gesture fallback in WebKit (synthetic clipboard)');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
