// Reads only media addresses present in public HTML hydration data.
// References: xyz5020/shortcut-downloader and bitabc/douyin-parser (public-page data approach).
const STATE_IDS = new Set(["RENDER_DATA","SIGI_STATE","__NEXT_DATA__","_ROUTER_DATA","_SSR_DATA","SSR_RENDER_DATA","__UNIVERSAL_DATA_FOR_REHYDRATION__"]);
const STATE_NAMES = "_ROUTER_DATA|_SSR_DATA|SSR_RENDER_DATA|__NEXT_DATA__|SIGI_STATE|RENDER_DATA|__UNIVERSAL_DATA_FOR_REHYDRATION__";

function parseState(raw) {
  const source = raw.trim();
  try { return JSON.parse(source); } catch {}
  if (/^%(?:7b|5b)/i.test(source)) {
    try { return JSON.parse(decodeURIComponent(source)); } catch {}
  }
  return null;
}

// Read exactly one balanced JSON literal without evaluating JavaScript.
function balancedJson(source, start) {
  const open = source[start];
  if (open !== "{" && open !== "[") return null;
  const stack = [];
  let quoted = false, escaped = false;
  for (let i=start;i<source.length;i++) {
    const c=source[i];
    if (quoted) {
      if (escaped) escaped=false;
      else if (c==="\\") escaped=true;
      else if (c==='"') quoted=false;
      continue;
    }
    if (c==='"') quoted=true;
    else if(c==="{"||c==="[") stack.push(c);
    else if(c==="}"||c==="]") {
      if (stack.pop() !== (c==="}"?"{":"[")) return null;
      if (!stack.length) return parseState(source.slice(start,i+1));
    }
  }
  return null;
}
function publicStates(html) {
  const result=[];
  for (const match of html.matchAll(/<script\b([^>]*)>([\s\S]*?)<\/script\s*>/gi)) {
    if (result.length>=12) break;
    const id=match[1].match(/\bid\s*=\s*(?:"([^"]+)"|'([^']+)'|([^\s>]+))/i);
    if (id && STATE_IDS.has(id[1]||id[2]||id[3])) {
      const data=parseState(match[2]);
      if(data) result.push(data);
    }
    const assignments=new RegExp(`(?:^|[;\\s])(?:(?:window|self|globalThis)\\.)?(?:${STATE_NAMES})\\s*=\\s*`,"g");
    for (const assignment of match[2].matchAll(assignments)) {
      const data=balancedJson(match[2],assignment.index+assignment[0].length);
      if(data) result.push(data);
      if(result.length>=12)break;
    }
  }
  return result;
}

export function douyinVideoId(pageUrl) {
  let url;
  try { url=new URL(pageUrl); } catch {return null;}
  if (!/(^|\.)(?:douyin\.com|iesdouyin\.com)$/i.test(url.hostname)) return null;
  const path = url.pathname.match(/\/(?:video)\/(\d{10,24})(?:\/|$)/);
  const id=path?.[1]||url.searchParams.get("modal_id")||url.searchParams.get("aweme_id");
  return /^\d{10,24}$/.test(id||"")?id:null;
}

function collectAddress(value, urls, depth=0) {
  if (depth>4 || urls.size>=20 || !value) return;
  if(typeof value==="string") {
    if (/^https?:\/\//i.test(value)) urls.add(value);
    else if (/^\/\//.test(value)) urls.add("https:"+value);
    return;
  }
  if(Array.isArray(value)) {
    for(const child of value) collectAddress(child,urls,depth+1);
  } else if(typeof value==="object") {
    for(const name of ["url_list","urlList","src","url"]) collectAddress(value[name],urls,depth+1);
  }
}

export function extractPublicDouyinUrls(html,pageUrl) {
  const id=douyinVideoId(pageUrl);
  if(!id) return [];
  const urls=new Set();
  const pending=publicStates(html);
  for(let visited=0;pending.length && visited<25000 && urls.size<20;visited++) {
    const node=pending.pop();
    if(!node||typeof node!=="object")continue;
    const itemId=node.aweme_id??node.awemeId??node.item_id??node.itemId??node.id;
    // Avoid accidentally returning ads, recommended clips, images or audio from page state.
    if(String(itemId??"")===id && node.video && typeof node.video==="object") {
      const v=node.video;
      for(const name of ["download_addr","downloadAddr","play_addr","playAddr","play_addr_h264","playAddrH264"]) collectAddress(v[name],urls);
      for(const rate of (Array.isArray(v.bit_rate)?v.bit_rate:Array.isArray(v.bitRate)?v.bitRate:[])) {
        if(rate && typeof rate==="object") for(const name of ["play_addr","playAddr"])collectAddress(rate[name],urls);
      }
    }
    for(const child of Object.values(node)) if(child && typeof child==="object")pending.push(child);
  }
  return [...urls];
}
