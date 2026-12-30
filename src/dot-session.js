const lifetime=30*86400;
const random=()=>crypto.randomUUID().replaceAll("-","");
const now=()=>Math.floor(Date.now()/1000);
const cookie=(name,secret,age)=>name+"="+secret+"; Secure; HttpOnly; SameSite=Strict; Path=/api/dot/; Max-Age="+age;

async function digest(secret,nonce) {
  const bytes=new TextEncoder();
  const key=await crypto.subtle.importKey("raw",bytes.encode(secret),{name:"HMAC",hash:"SHA-256"},false,["sign"]);
  const sig=await crypto.subtle.sign("HMAC",key,bytes.encode("dot-device-v2:"+nonce));
  return Array.from(new Uint8Array(sig),x=>x.toString(16).padStart(2,"0")).join("");
}

// The displayed device ID grants no access. Only this browser has the HttpOnly nonce.
// Unauthenticated requests cannot create rows. Rotating DOT_TOKEN invalidates all sessions.
export async function dotSession(req,env,op,b,bearer,headers,fail) {
  const db=env.DB, post=req.method==="POST", secret=env.DOT_TOKEN;
  const same=req.headers.get("origin")===new URL(req.url).origin;
  if(!secret || secret.length<32 || (post && !bearer && !same)) fail(401,"未授权");
  const response=(data,set)=>Response.json(data,{headers:{...headers,...(set && {"set-cookie":set})}});
  if(post && op==="pair" && !bearer) {
    const nonce=random()+random();
    const fingerprint=(await digest(secret,nonce)).slice(0,24);
    return response({fingerprint},cookie("dot_pair",nonce,600));
  }
  if(post && op==="approve-device" && bearer) {
    if(typeof b.fingerprint!=="string" || !/^[a-f0-9]{24}$/.test(b.fingerprint)) fail(400,"设备标识无效");
    await db.prepare("DELETE FROM dot_sessions WHERE expires<=unixepoch()").run();
    await db.prepare("INSERT OR IGNORE INTO dot_sessions VALUES(?,'approved',?)").bind(b.fingerprint,now()+600).run();
    return response({ok:true});
  }
  const activate=post && op==="activate" && !bearer;
  if(activate || (post && op==="login" && bearer)) {
    if(activate) {
      const pair=req.headers.get("cookie")?.match(/(?:^|;\s*)dot_pair=([a-f0-9]{64})(?:;|$)/)?.[1];
      if(!pair) fail(401,"请重新申请配对");
      const fingerprint=(await digest(secret,pair)).slice(0,24);
      const accepted=await db.prepare("DELETE FROM dot_sessions WHERE fingerprint=? AND state='approved' AND expires>unixepoch() RETURNING fingerprint").bind(fingerprint).first();
      if(!accepted) fail(403,"设备尚未获准或配对已过期");
    }
    // Legacy active rows did not distinguish pair activation from direct key login.
    // Authenticate the origin of newly paired nonces without changing existing sessions.
    const seed=random();
    const nonce=seed+(activate ? (await digest(secret,"paired:"+seed)).slice(0,32) : random());
    const id=await digest(secret,nonce);
    await db.batch([
      db.prepare("DELETE FROM dot_sessions WHERE expires<=unixepoch()"),
      db.prepare("INSERT INTO dot_sessions VALUES(?,'active',?)").bind(id,now()+lifetime)
    ]);
    return response({ok:true},cookie("dot_session",nonce,lifetime));
  }
  if(bearer) return {};
  const nonce=req.headers.get("cookie")?.match(/(?:^|;\s*)dot_session=([a-f0-9]{64})(?:;|$)/)?.[1];
  if(!nonce) fail(401,"请连接巡检工作台");
  const session=await digest(secret,nonce);
  if(post && op==="logout") {
    await db.prepare("DELETE FROM dot_sessions WHERE fingerprint=?").bind(session).run();
    return response({ok:true},cookie("dot_session","",0));
  }
  const row=await db.prepare("SELECT expires FROM dot_sessions WHERE fingerprint=? AND state='active' AND expires>unixepoch()").bind(session).first();
  if(!row) fail(401,"会话已过期");
  const paired=nonce.slice(32)===(await digest(secret,"paired:"+nonce.slice(0,32))).slice(0,32);
  return {session,expires:row.expires,paired};
}

export async function sessionLease(env,session,id,run) {
  return digest(env.DOT_TOKEN,"lease:"+session+":"+id+":"+run);
}
