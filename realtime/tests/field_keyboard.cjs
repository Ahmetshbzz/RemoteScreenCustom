// Real browser + authenticated isolated Rust transport + synthetic screen/input helper.
// iOS software keyboard geometry is simulated; no physical user desktop or content accessed.
const { chromium, webkit } = require(process.env.PLAYWRIGHT_MODULE||'playwright');
const assert = require('node:assert/strict');
const password=require('node:fs').readFileSync(0,'utf8').trim();
(async()=>{
 const engine=process.env.ENGINE==='webkit'?webkit:chromium;
 const browser=await engine.launch({executablePath:engine===chromium?process.env.CHROMIUM_PATH:process.env.WEBKIT_PATH});
 try {
  const page=await browser.newPage({viewport:{width:390,height:844},hasTouch:true,isMobile:true});
  await page.addInitScript(()=>Object.defineProperty(navigator,'maxTouchPoints',{value:5}));
  await page.goto(`http://127.0.0.1:${process.env.RS_TEST_PORT}/`);
  await page.fill('#password',password);await page.locator('form').evaluate(el=>el.requestSubmit());
  await page.waitForFunction(()=>document.querySelector('#frameWait')?.hidden,{},{timeout:20000});
  await page.waitForTimeout(700);
  async function tap(x,y){const p=await page.evaluate(([x,y])=>{const el=document.querySelector('#screen'),r=el.getBoundingClientRect();const ratio=el.naturalWidth/el.naturalHeight;let w=r.width,h=r.height;if(w/h>ratio)w=h*ratio;else h=w/ratio;return {x:r.left+(r.width-w)/2+w*x,y:r.top+(r.height-h)/2+h*y}},[x,y]);await page.touchscreen.tap(p.x,p.y);}
  const active=()=>page.locator('#keyboard').evaluate(el=>el.classList.contains('active'));
  const hidden=()=>page.locator('#typing').evaluate(el=>el.hidden);
  // Tab on top of a huge terminal text area must not even activate the editor.
  await tap(.5,.15);await page.waitForTimeout(500);assert.equal(await hidden(),true);assert.equal(await active(),false);
  // A mapped input is focused synchronously, but the panel must stay inactive until viewport evidence.
  await tap(.5,.72);await page.waitForFunction(()=>document.activeElement?.id==='text');assert.equal(await active(),false);
  await page.evaluate(()=>{Object.defineProperty(visualViewport,'height',{value:450,configurable:true});Object.defineProperty(visualViewport,'offsetTop',{value:100,configurable:true});visualViewport.dispatchEvent(new Event('resize'));});
  await page.waitForFunction(()=>document.querySelector('#keyboard').classList.contains('active'));await page.waitForTimeout(350);assert.equal(await active(),true);assert.equal(await hidden(),false);
  await page.locator('#hideKeyboard').click();await page.evaluate(()=>{delete visualViewport.height;delete visualViewport.offsetTop;visualViewport.dispatchEvent(new Event('resize'));});
  // A late positive reply without a software keyboard must time out instead of leaving a green ghost.
  await tap(.5,.92);await page.waitForTimeout(1300);assert.equal(await hidden(),true);assert.equal(await active(),false);
  // Hardware keyboards and floating keyboards need not shrink visualViewport.
  await tap(.5,.72);
  await page.waitForFunction(()=>document.activeElement?.id==='text');
  await page.keyboard.insertText('s');
  await page.evaluate(()=>visualViewport.dispatchEvent(new Event('resize')));
  await page.waitForTimeout(1100);
  assert.equal(await active(),true);
  assert.equal(await page.locator('#text').inputValue(),'s');
  console.log(`PASS ${process.env.ENGINE}: blocked tab, viewport and real input activation, late rejection ignored, keyboard retained without resize`);
 } finally {await browser.close();}
})().catch(e=>{console.error(e);process.exitCode=1;});
