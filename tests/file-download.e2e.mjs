import { createServer } from 'node:net';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { basename, dirname, join, resolve } from 'node:path';
import { tmpdir } from 'node:os';
import { chromium } from 'playwright';
import { launchOptions } from './browser-runtime.mjs';

const root=resolve(import.meta.dirname,'..');
const freePort=()=>new Promise((resolvePort,reject)=>{const probe=createServer();probe.once('error',reject);probe.listen(0,'127.0.0.1',()=>{const address=probe.address();if(!address||typeof address==='string')return reject(new Error('Could not allocate file download test port'));probe.close(error=>error?reject(error):resolvePort(address.port))})});
const port=await freePort();
const base=`http://127.0.0.1:${port}`;
const fixtureRoot=mkdtempSync(join(tmpdir(),'codex-webui-download-'));
const fixture=join(fixtureRoot,"agent's result.txt");
const body='downloaded from the Codex conversation\n';
writeFileSync(fixture,body);
writeFileSync(join(fixtureRoot,'preview.md'),'# Preview heading\n\n**Bold text**\n\n<img src="https://preview.invalid/image.png">\n<script>window.previewScriptRan=true</script>');
writeFileSync(join(fixtureRoot,'large.log'),'first line\nsecond line\nthird line\n'+'a'.repeat(512*1024));
const server=Bun.spawn(['bun','run','server.ts'],{cwd:root,env:{...process.env,HOME:fixtureRoot,CODEX_HOME:join(fixtureRoot,'.codex'),CODEX_WEBUI_CWD:fixtureRoot,HOST:'127.0.0.1',PORT:String(port)},stdout:'ignore',stderr:'ignore'});
let browser;
let uploadedDirectory;
const pastedFiles=[];

try{
  for(let attempt=0;attempt<80;attempt++){
    try{if((await fetch(`${base}/api/health`)).ok)break}catch{}
    if(attempt===79)throw new Error('File download test server did not become ready');
    await Bun.sleep(100);
  }

  const direct=await fetch(`${base}/api/files/download?path=${encodeURIComponent(fixture)}&cwd=${encodeURIComponent(fixtureRoot)}`);
  if(!direct.ok||await direct.text()!==body)throw new Error('Authenticated file endpoint did not stream the fixture');
  if(!direct.headers.get('content-disposition')?.includes("filename*=UTF-8''agent%27s%20result.txt"))throw new Error(`Unexpected content disposition: ${direct.headers.get('content-disposition')}`);
  if(direct.headers.get('cache-control')!=='no-store'||direct.headers.get('x-content-type-options')!=='nosniff')throw new Error('File endpoint security headers are incomplete');
  const denied=await fetch(`${base}/api/files/download?path=${encodeURIComponent('/etc/hosts')}`);
  if(denied.status!==404)throw new Error(`Outside files must be rejected, got ${denied.status}`);

  const uploadHeaders={'content-type':'application/octet-stream'};
  const upload=await fetch(`${base}/api/files/upload?name=..%2Fattachment.txt`,{method:'POST',headers:uploadHeaders,body});
  if(upload.status!==201)throw new Error(`File upload failed with status ${upload.status}`);
  const {path:uploadedPath}=await upload.json();
  uploadedDirectory=dirname(uploadedPath);
  if(dirname(uploadedDirectory)!==join(root,'tmp')||basename(uploadedPath)!=='attachment.txt'||readFileSync(uploadedPath,'utf8')!==body)throw new Error('Upload did not save the fixture under the local tmp directory');
  const uploadedText=await fetch(`${base}/api/files/download?path=${encodeURIComponent(uploadedPath)}`);
  if(!uploadedText.ok||await uploadedText.text()!==body)throw new Error('Could not download the uploaded attachment from a separate workspace');
  const rejectedUpload=await fetch(`${base}/api/files/upload?name=..%2F..`,{method:'POST',headers:uploadHeaders,body});
  if(rejectedUpload.status!==400)throw new Error('Upload accepted an invalid basename');

  browser=await chromium.launch(launchOptions());
  const page=await browser.newPage({acceptDownloads:true,viewport:{width:1000,height:720}});
  await page.goto(base,{waitUntil:'networkidle'});
  await page.waitForFunction(()=>globalThis.__codexWebuiDebug);
  const screenshot=readFileSync(join(root,'public/assets/codex-app-icon-128.png')).toString('base64');
  await page.locator('#prompt').fill('Look at this screenshot');
  const uploads=[];
  page.on('response',response=>{
    if(response.url().includes('/api/files/upload?'))uploads.push(response.json().then(result=>pastedFiles.push(result.path)));
  });
  const imagePastePrevented=await page.evaluate(screenshot=>{
    const prompt=document.querySelector('#prompt'),clipboard=new DataTransfer();
    const png=Uint8Array.from(atob(screenshot),byte=>byte.charCodeAt(0));
    clipboard.items.add(new File([png],'clipboard.png',{type:'image/png'}));
    const paste=()=>prompt.dispatchEvent(new ClipboardEvent('paste',{clipboardData:clipboard,bubbles:true,cancelable:true}));
    const first=paste(),second=paste();
    return !first&&!second;
  },screenshot);
  if(!imagePastePrevented)throw new Error('Image-only paste should be handled by the attachment uploader');
  await page.waitForFunction(()=>document.querySelector('#prompt').value.split('Attached file: ').length===3);
  await Promise.all(uploads);
  if(pastedFiles.length!==2||pastedFiles.some(path=>dirname(dirname(path))!==join(root,'tmp')||!readFileSync(path).equals(Buffer.from(screenshot,'base64'))))throw new Error('Pasted images did not upload to tmp with their original bytes');
  for(const [route,type] of [['images/local','image/png'],['files/download','application/octet-stream']]){
    const response=await fetch(`${base}/api/${route}?path=${encodeURIComponent(pastedFiles[0])}`);
    if(!response.ok||response.headers.get('content-type')!==type||!Buffer.from(await response.arrayBuffer()).equals(Buffer.from(screenshot,'base64')))throw new Error(`Uploaded image did not round-trip via ${route}`);
  }
  if(!(await page.locator('#prompt').inputValue()).startsWith('Look at this screenshot'))throw new Error('Pasting an image replaced the draft');
  const textPasteAllowed=await page.evaluate(()=>{
    const clipboardData=new DataTransfer();
    clipboardData.setData('text/plain','Plain text');
    return document.querySelector('#prompt').dispatchEvent(new ClipboardEvent('paste',{clipboardData,bubbles:true,cancelable:true}));
  });
  if(!textPasteAllowed)throw new Error('Normal text paste should retain its default behavior');
  await page.evaluate(({fixture,fixtureRoot,pastedImage})=>{
    const api=globalThis.__codexWebuiDebug;
    api.state.active={id:'download-thread',cwd:'/tmp',source:'local'};
    document.querySelector('#conversation').replaceChildren();
    api.notify('item/completed',{turnId:'download-turn',item:{id:'uploaded-image',type:'imageView',status:'completed',imagePaths:[pastedImage]}});
    api.notify('item/completed',{turnId:'download-turn',item:{id:'download-answer',type:'agentMessage',phase:'final_answer',cwd:fixtureRoot,text:`The result is ready. :codex-file-citation{path="${fixture}" purpose="output" artifact_kind="workbook"}\n\n[Markdown](preview.md) [Log](large.log:2-3)`}});
  },{fixture,fixtureRoot,pastedImage:pastedFiles[0]});
  await page.locator('.message-image-button').click();
  await page.waitForFunction(()=>document.querySelector('#imageViewer')?.open&&document.querySelector('#imageViewerImage')?.naturalWidth===128);
  await page.keyboard.press('Escape');
  await page.getByRole('link',{name:'Markdown',exact:true}).click();
  await page.getByRole('heading',{name:'Preview heading'}).waitFor();
  if(await page.locator('#filePreviewContent strong').textContent()!=='Bold text')throw new Error('Markdown was not rendered');
  if(await page.locator('#filePreviewContent img,#filePreviewContent script').count()||
     await page.evaluate(()=>Boolean(window.previewScriptRan)))throw new Error('Preview rendered active Markdown content');
  await page.keyboard.press('Escape');
  await page.getByRole('link',{name:'Log',exact:true}).click();
  await page.locator('#filePreviewContent mark').waitFor();
  if(await page.locator('#filePreviewContent mark').textContent()!=='second line\nthird line')throw new Error('Preview did not highlight cited log lines');
  if(!(await page.locator('#filePreviewStatus').textContent()).includes('512 KiB'))throw new Error('Large preview did not indicate truncation');
  await page.keyboard.press('Escape');
  const link=page.getByRole('link',{name:"agent's result.txt",exact:true});
  await link.waitFor();
  const attributes=await link.evaluate(node=>({href:node.getAttribute('href'),download:node.getAttribute('download'),path:node.dataset.fileDownload}));
  if(!attributes.href?.startsWith('/api/files/download?')||attributes.download!=="agent's result.txt"||attributes.path!==fixture)throw new Error(`Unexpected download link: ${JSON.stringify(attributes)}`);
  await link.click();
  await page.locator('#filePreviewContent pre').waitFor();
  if(await page.locator('#filePreviewContent pre').textContent()!==body)throw new Error('Text preview did not show the file contents');
  const downloadPromise=page.waitForEvent('download');
  await page.locator('#filePreviewDownload').click();
  const download=await downloadPromise;
  const downloadedPath=await download.path();
  if(download.suggestedFilename()!=="agent's result.txt"||!downloadedPath||readFileSync(downloadedPath,'utf8')!==body)throw new Error(`Browser download was incorrect: ${download.suggestedFilename()}`);
  console.log(JSON.stringify({endpoint:'ok',attributes,suggestedFilename:download.suggestedFilename(),content:'ok'},null,2));
}finally{
  if(uploadedDirectory&&dirname(uploadedDirectory)===join(root,'tmp'))rmSync(uploadedDirectory,{recursive:true,force:true});
  await browser?.close();
  for(const path of pastedFiles){
    if(path&&dirname(dirname(path))===join(root,'tmp'))rmSync(dirname(path),{recursive:true,force:true});
  }
  server.kill();
  await server.exited;
  rmSync(fixtureRoot,{recursive:true,force:true});
}
