// Stateless, short-lived batch proofs. Only the authenticated developer video
// API can issue them; every redemption still requires the developer session.
import {allowedUrl, mediaExtension, VideoError, mapConcurrent} from "../public/video-helpers.js";

export const MAX_VIDEO_REQUEST = 16*1024;
const MAX_PROOF_BYTES = 1024*1024;
const MAX_PROOFS = 256;
const TTL_MS = 10*60*1000;
const encoder = new TextEncoder();
const namespace = "naloia:video:hls-batch:v1\0";
const hex = bytes=>Array.from(bytes,b=>b.toString(16).padStart(2,"0")).join("");
const unhex = value=>Uint8Array.from(value.match(/../g),x=>parseInt(x,16));

async function proofKey(secret) {
  return crypto.subtle.importKey("raw",encoder.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign","verify"]);
}
function proofData(payload) {return encoder.encode(namespace+payload);}

export async function issueBatchTickets(url,plan,batchSize,secret,now=Date.now()) {
  const key=await proofKey(secret);
  const tickets=[];
  let remaining=MAX_PROOF_BYTES;
  for(let start=0;start<plan.segments.length && tickets.length<MAX_PROOFS;start+=batchSize) {
    const segments=plan.segments.slice(start,start+batchSize).map(s=>[
      s.url,s.key ? [s.key.url,hex(s.key.iv)] : null
    ]);
    const payload=JSON.stringify([now+TTL_MS,url,plan.fingerprint,start,segments]);
    // Respect the actual JSON request size, including escaping and the original
    // signed manifest URL. Oversized batches use the old playlist-based path.
    const size=encoder.encode(JSON.stringify({url,start,fingerprint:plan.fingerprint,ticket:{payload,signature:"0".repeat(64)}})).length;
    if(size>MAX_VIDEO_REQUEST || size>remaining) {tickets.push(null);continue;}
    remaining-=size;
    tickets.push(payload);
  }
  return mapConcurrent(tickets,8,undefined,async payload=>payload===null ? null : ({
    payload,signature:hex(new Uint8Array(await crypto.subtle.sign("HMAC",key,proofData(payload))))
  }));
}

export async function redeemBatchTicket(ticket,url,start,fingerprint,batchSize,env,now=Date.now()) {
  const invalid=()=>new VideoError("分片凭证无效，请重新解析",409);
  if (!ticket || typeof ticket.payload!=="string" || ticket.payload.length>MAX_VIDEO_REQUEST ||
      typeof ticket.signature!=="string" || !/^[0-9a-f]{64}$/.test(ticket.signature)) throw invalid();
  const key=await proofKey(env.ADMIN_PASSWORD);
  if(!await crypto.subtle.verify("HMAC",key,unhex(ticket.signature),proofData(ticket.payload))) throw invalid();
  let data;
  try {data=JSON.parse(ticket.payload);} catch {throw invalid();}
  if(!Array.isArray(data) || data.length!==5) throw invalid();
  const [expires,manifest,hash,index,entries]=data;
  if(!Number.isSafeInteger(expires) || expires>now+TTL_MS+60000 || manifest!==url || hash!==fingerprint ||
      !Number.isSafeInteger(start) || start<0 || start%batchSize!==0 || index!==start ||
      !Array.isArray(entries) || entries.length===0 || entries.length>batchSize) throw invalid();
  // A real, expired proof may use the backwards-compatible manifest path.
  // A forged or mismatched proof is rejected before any upstream network call.
  if(expires<=now) return null;
  return entries.map(entry=>{
    if(!Array.isArray(entry) || entry.length!==2) throw invalid();
    const segment=allowedUrl(entry[0],env);
    if(mediaExtension(segment)!=="ts")throw invalid();
    const raw=entry[1];
    let key=null;
    if(raw!==null){
      if(!Array.isArray(raw)||raw.length!==2||typeof raw[1]!=="string"||!/^[0-9a-f]{32}$/.test(raw[1]))throw invalid();
      key={url:allowedUrl(raw[0],env).href,iv:unhex(raw[1])};
    }
    return {url:segment.href,key};
  });
}
