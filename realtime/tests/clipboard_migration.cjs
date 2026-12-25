// Synthetic clipboard only; real browser and panel; no user clipboard touched.
const {webkit}=require('playwright');
const assert=require('node:assert/strict');
const password=require('node:fs').readFileSync(0,'utf8').trim(), sample='Türkçe İı şçğ\n✅';
(async()=>{const browser=await webkit.launch({executablePath:process.env.WEBKIT_PATH});try{
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});const errors=[],posts=[];page.on('pageerror',e=>errors.push(e.message));
 await page.route('**/api/clipboard',route=>{posts.push(route.request().postDataJSON());return route.fulfill({json:{revision:posts.length,text:sample}});});
 await page.addInitScript(text=>{Object.defineProperty(navigator,'clipboard',{value:{readText:async()=>text,write:async([item])=>{window.copied=await(await item.getType('text/plain')).text();}}});},sample);
 await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT}/`);await page.fill('#password',password);await page.locator('form').evaluate(el=>el.requestSubmit());await page.waitForFunction(()=>document.querySelector('#frameWait')?.hidden);
 await page.locator('#keyboard').click();await page.locator('#pastePhone').click();await page.waitForSelector('.clipNotice');assert.deepEqual(posts[0],{operation:'paste',text:sample});
 await page.locator('#hideKeyboard').click();await page.locator('#settings').click();await page.locator('.settings .shortcuts button:nth-child(2)').click();await page.waitForFunction(()=>window.copied);assert.equal(await page.evaluate(()=>window.copied),sample);assert.equal(posts[1].operation,'selection');
 assert.deepEqual(errors,[]);console.log('PASS typed clipboard paste and selected text copy in real WebKit');
}finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
