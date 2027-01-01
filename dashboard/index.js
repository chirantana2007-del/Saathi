import express from 'express';
import { judgeRouter } from './trigger.js';
import { rateLimit } from 'express-rate-limit';
import { openDatabase } from '../src/memory/db.js';
import { currentElder, signIn, signOut } from './auth.js';

export const dashboard=express.Router();
const escape=value=>String(value??'').replace(/[&<>"']/g,ch=>({'&':'&amp;','<':'&lt;','>':'&gt;','"':'&quot;',"'":'&#39;'}[ch]));
const css=`*{box-sizing:border-box}body{margin:0;background:#f7f5ef;color:#233a32;font:16px/1.5 system-ui,sans-serif}main{max-width:960px;margin:auto;padding:28px 20px}header{display:flex;align-items:center;justify-content:space-between;border-bottom:1px solid #ccd4ca;padding-bottom:14px}header strong{font: bold 27px Georgia,serif}h1,h2{font-family:Georgia,serif}h1{font-size:clamp(30px,5vw,46px);margin:28px 0 8px}h2{margin:0 0 10px;font-size:24px}p{margin:6px 0 18px}.grid{display:grid;gap:16px;grid-template-columns:repeat(auto-fit,minmax(min(100%,310px),1fr))}section{background:white;border:1px solid #d7ddd5;border-radius:12px;padding:22px}ul{list-style:none;padding:0;margin:0}li{padding:9px 0;border-top:1px solid #e1e6df;overflow-wrap:anywhere}li small{display:block;color:#505e55}label{display:block;margin:14px 0 5px}input,button{font:inherit;border-radius:6px;padding:8px 12px}input{width:100%;border:1px solid #64766c}button{background:#285441;color:white;border:0;cursor:pointer}.login{max-width:400px;margin:32px auto}.login button{margin-top:18px}.error{color:#902e22}`;
function page(title,content,logout=false) {
  return '<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1"><title>'+escape(title)+' · Saathi</title><style>'+css+'</style><main><header><strong>Saathi</strong>'+
    (logout?'<form action="/dashboard/logout" method="post"><button>Sign out</button></form>':'')+'</header>'+content+'</main></html>';
}
function login(error=false) {
  return page('Family sign-in','<section class="login"><h2>Family sign-in</h2>'+
    (error?'<p class="error" role="alert">Check your username and password.</p>':'')+
    '<form method="post" action="/dashboard/login"><label for="username">Username</label><input id="username" name="username" required autocomplete="username"><label for="password">Password</label><input id="password" name="password" type="password" required autocomplete="current-password"><button>Sign in</button></form><p><a href="/dashboard/judge/">Try the judge demo</a></p></section>');
}
function section(title, entries, empty) {
  const list=entries.map(([label,detail])=>'<li>'+escape(label)+'<small>'+escape(detail)+'</small></li>').join('');
  return '<section><h2>'+title+'</h2>'+(list?'<ul>'+list+'</ul>':'<p>'+empty+'</p>')+'</section>';
}
function familyPage(db,elder) {
  const rows=(sql)=>db.prepare(sql).all(elder.id);
  const stamp=new Intl.DateTimeFormat('en-GB',{timeZone:elder.timezone,dateStyle:'medium',timeStyle:'short'});
  const date=t=>stamp.format(new Date(t));
  const calls=rows('SELECT direction,status,started_at FROM calls WHERE elder_id=? ORDER BY started_at DESC LIMIT 10');
  const moods=rows('SELECT mood,created_at FROM call_summaries WHERE elder_id=? AND mood IS NOT NULL ORDER BY created_at DESC LIMIT 10');
  const doses=rows(`SELECT coalesce(m.friendly_name,m.name) AS medicine,l.local_date,l.slot,l.status FROM med_logs l
    JOIN medications m ON m.id=l.medication_id AND m.elder_id=l.elder_id WHERE l.elder_id=? ORDER BY l.local_date DESC,l.slot DESC LIMIT 10`);
  const alerts=rows("SELECT type,status,detail,created_at FROM alerts WHERE elder_id=? ORDER BY (status='open') DESC,created_at DESC LIMIT 10");
  return page('Family dashboard','<h1>'+escape(elder.name)+'’s check-ins</h1><p>Times shown in '+escape(elder.timezone)+'.</p><div class="grid">'+
    section('Recent calls',calls.map(c=>[c.direction+' · '+c.status,date(c.started_at)]),'No calls recorded yet.')+
    section('Mood',moods.map(m=>[m.mood,date(m.created_at)]),'No mood recorded yet.')+
    section('Medicine log',doses.map(d=>[d.medicine+' · '+d.status,d.local_date+' · '+d.slot]),'No doses logged yet.')+
    section('Alerts',alerts.map(a=>[a.type.replaceAll('_',' ')+' · '+a.status,[date(a.created_at),a.detail].filter(Boolean).join(' · ')]),'No alerts recorded.')+'</div>',true);
}

dashboard.use((_req,res,next)=>{
  res.set({'Cache-Control':'no-store','Referrer-Policy':'no-referrer','Content-Security-Policy':"default-src 'none'; style-src 'unsafe-inline'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'"});
  next();
});
dashboard.use(express.urlencoded({extended:false,limit:'4kb'}));
dashboard.use('/judge',judgeRouter(page));
dashboard.get('/login',(_req,res)=>res.send(login()));
dashboard.post('/login',rateLimit({windowMs:600000,limit:20,skipSuccessfulRequests:true}),async(req,res)=>{
  const db=openDatabase();
  try {
    if (!await signIn(db,req,res)) return res.status(401).send(login(true));
    res.redirect(303,'/dashboard/');
  } finally {db.close();}
});
dashboard.post('/logout',(req,res)=>{
  const db=openDatabase();
  try {signOut(db,req,res);res.redirect(303,'/dashboard/login');} finally {db.close();}
});
dashboard.get('/',(req,res)=>{
  const db=openDatabase();
  try {
    const elder=currentElder(db,req);
    if (!elder) return res.redirect(303,'/dashboard/login');
    res.send(familyPage(db,elder));
  } finally {db.close();}
});
