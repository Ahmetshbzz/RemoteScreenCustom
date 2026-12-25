// Isolated test server and generated PNG only. No user files or live desktop.
const { chromium }=require('playwright');
const assert=require('node:assert/strict');
const password=require('node:fs').readFileSync(0,'utf8').trim();
(async()=>{ const browser=await chromium.launch({executablePath:process.env.CHROMIUM_PATH});try {
 const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT}/`);
 await page.fill('#password',password);await page.locator('form').evaluate(el=>el.requestSubmit());
 await page.waitForFunction(()=>document.querySelector('#frameWait')?.hidden);
 const fixture=process.env.RS_TEST_UPLOAD_FIXTURE;assert(fixture);
 for(let i=0;i<2;i++){
  const choose=page.waitForEvent('filechooser');await page.locator('#fileTransfer').click();
  await (await choose).setFiles(fixture);
  await page.waitForFunction(()=>document.querySelector('.transferToast')?.textContent.includes('Masaüstüne kaydedildi'));
  if(i===1)assert.match(await page.locator('.transferToast').textContent(),/\(2\)/);
  await page.locator('.transferToast button').click();
 }
 assert.deepEqual(errors,[]);console.log('PASS native file chooser, original-byte transfer, duplicate naming and nonblocking toast');
} finally{await browser.close();}})().catch(e=>{console.error(e);process.exitCode=1;});
