/**
 * 咖啡（kafei）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 体育赛事直播聚合（央视频/YueChan/YY），首页为联赛与赛程列表
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';

/**
 * 主域名 2026-12 已迁到 kafeizhibo.cc：旧域名 kafeizhibo.com 整站 302，
 * API 路径会被跳成 SPA 首页 HTML，导致列表全空。这里把旧域名统一迁移到新域名，
 * 兼容配置库里已保存的旧地址；用户自定义的其它地址保持原样。
 */
var CEe="https://www.kafeizhibo.cc";
var KAFE_LEGACY_HOSTS=new Set(["kafeizhibo.com","www.kafeizhibo.com"]);
function Aqr(t){let e=String(t||"").trim();if(!e)return CEe;/^https?:\/\//i.test(e)||(e=`https://${e}`);try{let r=new URL(e);if(!["http:","https:"].includes(r.protocol)||!r.hostname)return CEe;return KAFE_LEGACY_HOSTS.has(r.hostname.toLowerCase())?CEe:r.origin}catch{return CEe}}
var OA=async t=>{let e=await t.db.getObjectDefault("/kafei",{});return Aqr(e?.url||CEe)};
var Cqr="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36",jft="live:",TEe="schedule:",NQi=/\.(m3u8|mp4|mkv|flv|avi|webm|mov)(?:[?#]|$)/i,Eqr=[{type_id:"schedule",type_name:"\u8D5B\u7A0B"},{type_id:"live",type_name:"\u76F4\u64AD"},{type_id:"replay",type_name:"\u5F55\u64AD"}],DQi=[{n:"\u5168\u90E8",v:"all"},{n:"\u70ED\u95E8",v:"hot"},{n:"\u8DB3\u7403",v:"1"},{n:"\u7BEE\u7403",v:"2"},{n:"\u7F51\u7403",v:"3"},{n:"\u53F0\u7403",v:"19"}],kQi=[{n:"\u5168\u90E8",v:"all"},{n:"\u70ED\u95E8",v:"hot"},{n:"NBA",v:"nba"},{n:"\u8DB3\u7403",v:"1"},{n:"\u7BEE\u7403",v:"2"}],PQi=[{n:"\u5168\u90E8",v:"all"},{n:"\u70ED\u95E8",v:"hot"},{n:"\u8DB3\u7403",v:"1"},{n:"\u7BEE\u7403",v:"2"},{n:"\u7F51\u7403",v:"3"},{n:"\u53F0\u7403",v:"19"}],vqr={live:[{key:"type",name:"",init:"all",value:DQi}],replay:[{key:"type",name:"",init:"all",value:kQi}],schedule:[{key:"type",name:"",init:"all",value:PQi}]},qft=new Map;
function Hft(t){return qft.has(t)||qft.set(t,{scheduleItemCache:new Map}),qft.get(t)}
function _qr(t){return t!=null&&pr(t)!==""}
function qN(t="",e){let r=pr(t);if(!r)return"";if(/^https?:\/\//i.test(r))return r;if(r.startsWith("//"))return`https:${r}`;try{return new URL(r,e).toString()}catch{return r}}
function Tqr(t="",e){let r=pr(t);return r?/^https?:\/\//i.test(r)?r:r.startsWith("//")?`https:${r}`:r.startsWith("/")?qN(r,e):/^[\w.-]+\.[a-z]{2,}(?:[/:?#]|$)/i.test(r)?`https://${r}`:r:""}
function OQi(t=""){return/^https?:\/\//i.test(pr(t))}
function BQi(t=""){return NQi.test(pr(t))}
function REe(t={},e){let r=qN(t.cover_image,e);return r&&!r.includes("default_cover")?r:qN(t.home_team_logo,e)||qN(t.away_team_logo,e)||r}
function Vft(t={},e){return qN(t.screenshot,e)||REe(t.match_info||t,e)||qN(t.avatar,e)||REe(t,e)}
function kg(t={}){return!_qr(t.home_score)||!_qr(t.away_score)?"":`${pr(t.home_score)} - ${pr(t.away_score)}`}
function BA(t={}){let e=pr(t.home_team),r=pr(t.away_team),n=pr(t.league_name),i=pr(t.match_name||t.title||t.name||(t.match_id??t.id)),s=e&&r?`${e} vs ${r}`:e||r||i||"\u8D5B\u4E8B\u5F55\u50CF";return n?`${s} (${n})`:s}
function Gft(t=""){let e=pr(t).toLowerCase();return{live:"\u76F4\u64AD\u4E2D",online:"\u5728\u7EBF",finished:"\u5DF2\u7ED3\u675F",upcoming:"\u672A\u5F00\u59CB"}[e]||pr(t)}
function MQi(t=""){let e=pr(t),r=e.match(/^(\d{4})-(\d{2})-(\d{2})\s+(\d{2}:\d{2})/);return r?{time:r[4],date:`${r[2]}-${r[3]}`}:{time:e,date:""}}
function Iqr(t={}){let e=t.data??t,r=[e?.total,e?.count,t?.total,t?.count];for(let n of r){let i=Number.parseInt(n,10);if(Number.isFinite(i)&&i>=0)return i}return null}
function Sqr(t,e,r,n=null){let i=Number.isFinite(n)?n:null;return{page:t,pagecount:i===null?t+(r.length>=e?1:0):Math.max(t,Math.ceil(i/e)),limit:e,total:i===null?(t-1)*e+r.length+(r.length>=e?1:0):i,list:r}}
async function YV(t,e,r={}){let n=e.startsWith("http")?e:`${t}/api/v1${e}`,i=await we.get(n,{params:r,headers:{"User-Agent":Cqr,Accept:"application/json, text/plain, */*",Referer:`${t}/pc/replay`},timeout:15e3,validateStatus:()=>!0});if(i.status<200||i.status>=400)throw new Error(`HTTP ${i.status} @ ${n}`);let s=typeof i.data=="string"?JSON.parse(i.data||"{}"):i.data||{},a=Number(s?.code);if(Number.isFinite(a)&&a!==0&&a!==200)throw new Error(s?.message||s?.msg||`API code=${s.code}`);return s}
async function Rqr(t,e=1,r=30,{league:n="",type:i=""}={}){let s={page:e,size:r};return n?s.league=n:i&&i!=="all"&&i!=="nba"&&(s.type=i),YV(t,"/recordings",s)}
async function Nqr(t,e="all"){return YV(t,"/archor",{type:e||"all",_t:Date.now()})}
async function LQi(t,e){return YV(t,`/room/${encodeURIComponent(e)}`)}
async function Dqr(t,e="hot",r=1,n=30){return YV(t,"/schedule",{type:e||"hot",page:r,size:n,platform:"pc",_t:Date.now()})}
function kqr(t={},e){let r=pr(t.match_id??t.id),n=pr(t.recording_count),i=[kg(t),pr(t.start_time),n?`${n}\u4E2A\u5F55\u50CF`:""].filter(Boolean);return{vod_id:r,vod_name:BA(t),vod_pic:REe(t,e),vod_remarks:i.join(" | "),type_name:pr(t.league_name)}}
function Pqr(t={},e){let r=t.match_info||t,n=pr(t.room_id||t.archor?.room_id||t.match_id),i=Gft(t.status||r.status),s=pr(t.heat),a=[i,kg(t)||kg(r),s?`\u70ED\u5EA6 ${s}`:""].filter(Boolean);return{vod_id:n?`${jft}${n}`:"",vod_name:pr(t.title)||BA(r),vod_pic:Vft(t,e),vod_remarks:a.join(" | "),type_name:pr(t.league_name||r.league_name)}}
function Oqr(t={}){if(t.archor?.room_id)return pr(t.archor.room_id);let r=(Array.isArray(t.archors)?t.archors:[]).find(n=>n?.room_id);return pr(r?.room_id||t.room_id)}
function Bqr(t={},e,r){let n=Oqr(t),i=pr(t.match_id??t.id),s=n&&i?`${TEe}${i}:${n}`:"",a=MQi(t.start_time),o=[a.time||Gft(t.status),a.date,kg(t),t.is_hot?"\u70ED\u95E8":""].filter(Boolean);return s&&r.scheduleItemCache.set(s,t),{vod_id:s,vod_name:pr(t.title)||BA(t),vod_pic:Vft(t,e),vod_remarks:o.join(" | "),type_name:pr(t.league_name)}}
function Mqr(t,e){return(pr(t)||e).replace(/[$#]/g," ").replace(/\s+/g," ").trim()||e}
function wqr(t=[],e="\u64AD\u653E",r){return t.map((n,i)=>{let s=Tqr(n.video_url||n.stream_url||n.url||n.play_url,r);return s?`${Mqr(n.title||n.name,`${e}${i+1}`)}$${encodeURIComponent(s)}`:""}).filter(Boolean).join("#")}
function UQi(t=""){let e=pr(t);if(!e)return"";try{return decodeURIComponent(e)}catch{return e}}
function $Qi(t=""){let e=t.match(/^https?:\/\/hello\.ooo0ooo\.top\/replay\/([a-f\d]+vodsgp(\d+)\/[^?#]+\.m3u8)([?#].*)?$/i);return e?`https://${e[2]}.vod2.myqcloud.com/${e[1]}${e[3]||""}`:t}
function FQi(t=""){let e=pr(t);return e==="live"?"all":e.startsWith("live_")?e.slice(5)||"all":null}
function qQi(t={}){let e=t.room_info||{},r=t.archor||{},n=t.teams||{};return{match_id:e.match_id||t.match_id,room_id:e.room_id||r.room_id,title:e.title||r.name,league_name:e.league||e.league_name,home_team:n.home?.name||e.home_team,away_team:n.away?.name||e.away_team,home_team_logo:n.home?.logo,away_team_logo:n.away?.logo,home_score:e.home_score??t.home_score,away_score:e.away_score??t.away_score,status:t.status||e.status||r.status,screenshot:r.screenshot,screenshot_updated_at:r.screenshot_updated_at,avatar:r.avatar||e.avatar,heat:r.heat,notice:e.notice||e.notice_h5}}
function jQi(t={}){return{match_id:t.match_id||t.id,room_id:Oqr(t),title:pr(t.title)||BA(t),league_name:t.league_name,home_team:t.home_team||t.homeTeam?.name,away_team:t.away_team||t.awayTeam?.name,home_team_logo:t.home_team_logo||t.homeTeam?.logo,away_team_logo:t.away_team_logo||t.awayTeam?.logo,home_score:t.home_score,away_score:t.away_score,status:t.status,screenshot:t.screenshot,avatar:t.archor?.avatar,heat:t.archor?.heat,start_time:t.start_time,notice:t.is_hot?"\u70ED\u95E8\u8D5B\u7A0B":""}}
function HQi(t={},e){let r=[],n=new Set,i=(s={},a="\u7EBF\u8DEF")=>{let o=Tqr(s.stream_url||s.url||s.play_url,e);!o||n.has(o)||(n.add(o),r.push({name:Mqr(s.name||s.title,`${a}${r.length+1}`),url:o}))};return i(t,"\u7EBF\u8DEF"),i(t.archor,"\u4E3B\u64AD"),(Array.isArray(t.archors)?t.archors:[]).forEach(s=>i(s,"\u4E3B\u64AD")),(Array.isArray(t.signals)?t.signals:[]).forEach(s=>i(s,"\u7EBF\u8DEF")),[t.external_signals_pc,t.external_signals,t.external_signals_h5,t.room_info?.external_signals_pc,t.room_info?.external_signals,t.room_info?.external_signals_h5].forEach(s=>{(Array.isArray(s)?s:[]).forEach(a=>i(a,"\u5916\u90E8"))}),r}
/** 直播线路可用性探测：只调整顺序，不删线路；探测全失败时保持原顺序 */
var kfeiStreamCache=new Map,KFEI_STREAM_TTL=120000;
async function kfeiProbe(u,base){let n=qN(u,base);if(!OQi(n))return!1;let c=kfeiStreamCache.get(n);if(c&&Date.now()-c.at<KFEI_STREAM_TTL)return c.ok;let ok=!1;try{let r=await we.get(n,{headers:{"User-Agent":Cqr,Referer:base},timeout:2500,validateStatus:()=>!0});ok=r.status>=200&&r.status<400&&/#EXTM3U/i.test(pr(typeof r.data==="string"?r.data.slice(0,200):""))}catch(e){ok=!1}kfeiStreamCache.set(n,{ok,at:Date.now()});return ok}
async function kfeiOrderLines(a,base){if(a.length<2)return a;let f=await Promise.all(a.map(x=>kfeiProbe(x.url,base)));if(!f.some(Boolean))return a;return a.map((x,i)=>({x,ok:f[i]})).sort((x,y)=>Number(y.ok)-Number(x.ok)).map(v=>v.x)}
async function VQi(t,e){return{}}
async function GQi(t,e){let r=await OA(t.server),n=Hft(r);try{let i=await Dqr(r,"all",1,30),s=jN(i).map(a=>Bqr(a,r,n)).filter(a=>a.vod_id&&a.vod_name);return{class:Eqr,filters:vqr,list:s}}catch(i){return console.error("kafei home failed:",i.message),{class:Eqr,filters:vqr,list:[]}}}
async function QQi(t,e){let r=await OA(t.server),n=Hft(r),i=pr(t.body?.id||"all"),s=Math.max(1,Number.parseInt(t.body?.page||1,10)),a=t.body?.filters||{};if(i==="schedule"){let x=pr(a.type||"all"),d=30;try{let f=await Dqr(r,x,s,d),p=jN(f).map(h=>Bqr(h,r,n)).filter(h=>h.vod_id&&h.vod_name);return Sqr(s,d,p,Iqr(f))}catch(f){return console.error("kafei schedule category failed:",x,f.message),{page:s,pagecount:s,limit:d,total:0,list:[]}}}let o=FQi(i);if(o!==null){let x=pr(a.type||o||"all");if(s>1)return{page:s,pagecount:1,limit:100,total:0,list:[]};try{let d=await Nqr(r,x),f=jN(d).map(p=>Pqr(p,r)).filter(p=>p.vod_id&&p.vod_name);return{page:1,pagecount:1,limit:f.length||100,total:f.length,list:f}}catch(d){return console.error("kafei live category failed:",i,d.message),{page:1,pagecount:1,limit:100,total:0,list:[]}}}let c=i==="replay"?pr(a.type||"all"):i,u=c.toLowerCase(),l=u==="nba"?20:30;try{let x=await Rqr(r,s,l,{league:u==="nba"?"NBA":"",type:u==="all"?"":c}),d=jN(x).map(f=>kqr(f,r)).filter(f=>f.vod_id&&f.vod_name);return Sqr(s,l,d,Iqr(x))}catch(x){return console.error("kafei category failed:",i,x.message),{page:s,pagecount:s,limit:l,total:0,list:[]}}}
async function zQi(t,e){let r=await OA(t.server),n=Hft(r),i=Array.isArray(t.body?.id)?t.body.id:[t.body?.id],s=[];for(let a of i){let o=pr(a);if(o)try{if(o.startsWith(jft)||o.startsWith(TEe)){let g=o.startsWith(TEe),y=g?o.slice(TEe.length).split(":").pop():o.slice(jft.length),b=g?n.scheduleItemCache.get(o):null,A=b?null:await LQi(r,y),E=b||A?.data||{},I=b?jQi(E):qQi(E),w=(await kfeiOrderLines(HQi(E,r),r)).map(T=>`${T.name}$${encodeURIComponent(T.url)}`).join("#");s.push({vod_id:o,vod_name:pr(I.title)||BA(I),vod_pic:Vft(I,r),type_name:pr(I.league_name),vod_remarks:[Gft(I.status),kg(I)].filter(Boolean).join(" | "),vod_content:[pr(I.league_name),pr(I.title)||BA(I),kg(I)?`\u6BD4\u5206 ${kg(I)}`:"",pr(I.start_time)?`\u6BD4\u8D5B\u65F6\u95F4: ${pr(I.start_time)}`:"",pr(I.notice)].filter(Boolean).join("\uFF0C"),vod_play_from:w?"\u76F4\u64AD":"",vod_play_url:w});continue}let u=(await YV(r,`/match/${encodeURIComponent(o)}/recordings`)).data||{},l=u.match||u,x=Array.isArray(u.replays)?u.replays:[],d=Array.isArray(u.highlights)?u.highlights:[],f=[],p=[],h=wqr(x,"\u5F55\u50CF",r);h&&(f.push("\u5F55\u50CF"),p.push(h));let m=wqr(d,"\u96C6\u9526",r);m&&(f.push("\u96C6\u9526"),p.push(m)),s.push({vod_id:o,vod_name:BA(l),vod_pic:REe(l,r),type_name:pr(l.league_name),vod_remarks:kg(l),vod_content:[pr(l.league_name),pr(l.match_round),BA(l),kg(l)?`\u6BD4\u5206 ${kg(l)}`:"",pr(l.start_time)?`\u6BD4\u8D5B\u65F6\u95F4: ${pr(l.start_time)}`:""].filter(Boolean).join("\uFF0C"),vod_play_from:f.join("$$$"),vod_play_url:p.join("$$$")})}catch(c){console.error("kafei detail failed:",o,c.message)}}return{list:s}}
async function YQi(t,e){let r=await OA(t.server),n=$Qi(UQi(t.body?.id));return n?{parse:OQi(n)&&!BQi(n)?1:0,url:n,header:{"User-Agent":Cqr,Referer:r,Origin:r}}:{parse:0,url:"",header:{}}}
async function KQi(t,e){let r=await OA(t.server),n=pr(t.body?.wd||t.body?.keyword).toLowerCase(),i=100;if(!n)return{page:1,pagecount:1,limit:i,total:0,list:[]};try{let[s,a]=await Promise.allSettled([Nqr(r,"all"),Rqr(r,1,i)]),o=s.status==="fulfilled"?jN(s.value):[],c=a.status==="fulfilled"?jN(a.value):[],u=o.filter(d=>{let f=d.match_info||d;return[d.title,d.name,d.home_team,d.away_team,d.league_name,f.home_team,f.away_team,f.league_name].map(pr).join(" ").toLowerCase().includes(n)}).map(d=>Pqr(d,r)),l=c.filter(d=>[d.home_team,d.away_team,d.league_name,d.match_name,d.title].map(pr).join(" ").toLowerCase().includes(n)).map(d=>kqr(d,r)),x=[...u,...l].filter(d=>d.vod_id&&d.vod_name);return{page:1,pagecount:1,limit:i,total:x.length,list:x}}catch(s){return console.error("kafei search failed:",s.message),{page:1,pagecount:1,limit:i,total:0,list:[]}}}
var Lqr={meta:{key:"kafei",name:"\u300C\u76F4\u300D\u5496\u5561",type:3},api:async t=>{t.post("/init",VQi),t.post("/home",GQi),t.post("/category",QQi),t.post("/detail",zQi),t.post("/play",YQi),t.post("/search",KQi)},check:OA};

export default {
    meta: {key: 'kafei', name: "咖啡", type: 3},
    api: async (fastify) => {
        await Lqr.api(fastify);
        if (typeof Lqr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await Lqr.check(request.server)}));
        }
    },
};
