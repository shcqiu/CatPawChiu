/**
 * 稀饭（xifannext）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';

var v3e="https://next.xifanacg.com";
function VLr(t){let e=String(t||"").trim();if(!e)return v3e;/^https?:\/\//i.test(e)||(e=`https://${e}`);try{let r=new URL(e);return["http:","https:"].includes(r.protocol)&&r.hostname?r.origin:v3e}catch{return v3e}}
var mA=async t=>{let e=await t.db.getObjectDefault("/xifannext",{});return VLr(e?.url||v3e)};
var VI={key:"xifannext",name:"\u7A00\u996D\u52A8\u6F2B Next",ua:"Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/135.0.0.0 Safari/537.36",timeout:15e3},gA=24,xFi=3600*1e3,HI=new Map,uV={n:"\u5168\u90E8",v:""},GLr=[{type_id:"all",type_name:"\u5168\u90E8\u756A\u5267"},{type_id:"recent",type_name:"\u6700\u8FD1\u66F4\u65B0"},{type_id:"ranking",type_name:"\u6392\u884C\u699C"},{type_id:"schedule",type_name:"\u5468\u8868"}],dFi={key:"format",name:"",init:"",value:[uV,{n:"TV \u52A8\u753B",v:"tv"},{n:"\u5267\u573A\u7248",v:"movie"},{n:"OVA",v:"ova"},{n:"OAD",v:"oad"},{n:"Web \u52A8\u753B",v:"web"},{n:"\u5176\u4ED6",v:"other"}]},fFi={key:"finished",name:"",init:"",value:[uV,{n:"\u8FDE\u8F7D\u4E2D",v:"0"},{n:"\u5B8C\u7ED3",v:"1"}]},pFi={key:"year",name:"",init:"",value:(()=>{let t=[uV];for(let e=2026;e>=2007;e-=1)t.push({n:String(e),v:String(e)});return t.push({n:"\u66F4\u65E9",v:"older"}),t})()},hFi={key:"tag",name:"",init:"",value:[uV,...["\u6F2B\u753B\u6539","\u5C0F\u8BF4\u6539","\u5947\u5E7B","\u6218\u6597","\u539F\u521B","\u604B\u7231","\u6821\u56ED","\u65E5\u5E38","\u767E\u5408","\u540E\u5BAB","\u79D1\u5E7B","\u6E38\u620F\u6539","\u60AC\u7591","\u5192\u9669","\u7A7F\u8D8A","\u97F3\u4E50","\u8FD0\u52A8","\u673A\u6218","\u559C\u5267","\u5C11\u5E74\u5411","\u63A8\u7406","\u5C11\u5973\u5411","\u804C\u573A","\u7F8E\u98DF","\u9752\u5E74\u5411"].map(t=>({n:t,v:t}))]},mFi={key:"sort",name:"",init:"title",value:[{n:"\u6807\u9898",v:"title"},{n:"\u70ED\u5EA6",v:"view_count"},{n:"\u8BC4\u5206",v:"bangumi_score"},{n:"\u6700\u65B0",v:"release_date"}]},gFi={key:"days",name:"",init:"7",value:[{n:"7 \u5929",v:"7"},{n:"14 \u5929",v:"14"}]},yFi={key:"kind",name:"",init:"trending_week",value:[{n:"\u70ED\u5EA6",v:"trending_week"},{n:"\u8BC4\u5206",v:"rating"},{n:"\u98D9\u5347",v:"rising"},{n:"\u5B9D\u85CF",v:"hidden_gem"},{n:"\u5F39\u5E55",v:"danmaku_heat"}]},bFi={key:"section",name:"",init:"all",value:[{n:"\u603B\u699C",v:"all"},{n:"\u65B0\u756A",v:"ongoing"},{n:"\u5B8C\u7ED3",v:"finished"},{n:"\u5267\u573A\u7248",v:"movie"},{n:"\u7F8E\u6F2B",v:"western"}]},AFi={key:"weekday",name:"",init:"",value:[uV,{n:"\u5468\u4E00",v:"0"},{n:"\u5468\u4E8C",v:"1"},{n:"\u5468\u4E09",v:"2"},{n:"\u5468\u56DB",v:"3"},{n:"\u5468\u4E94",v:"4"},{n:"\u5468\u516D",v:"5"},{n:"\u5468\u65E5",v:"6"}]},QLr={all:[dFi,fFi,pFi,hFi,mFi],recent:[gFi],ranking:[yFi,bFi],schedule:[AFi]};
function Dy(t){return String(t||"").replace(/<script[\s\S]*?<\/script>/gi," ").replace(/<style[\s\S]*?<\/style>/gi," ").replace(/<[^>]+>/g," ").replace(/&nbsp;/gi," ").replace(/&amp;/gi,"&").replace(/&#39;/g,"'").replace(/&quot;/g,'"').replace(/\s+/g," ").trim()}
function adt(t,e){let r=String(t||"").trim();if(!r)return"";if(/^https?:\/\//i.test(r))return r;try{return new URL(r,`${e}/`).href}catch{return""}}
function KLr(t,e){let r=adt(t,e);if(!r)return"";try{let n=new URL(r);if(n.pathname==="/_next/image")return decodeURIComponent(n.searchParams.get("url")||r)}catch{}return r}
function EFi(t){try{return Buffer.from(JSON.stringify(t||{}),"utf8").toString("base64")}catch{return""}}
function vFi(t){try{return JSON.parse(Buffer.from(t||"","base64").toString("utf8"))}catch{return{}}}
function WLr(t){return Dy(t).replace(/[$#]/g," ").trim()}
function odt(t){let e=String(t||"").trim();return e&&e.match(/(?:\/anime\/|^)(\d+)/)?.[1]||""}
function rm(...t){return t.find(e=>e!=null&&e!=="")}
function _Fi(t={}){return{...t.extend||{},...t.filter||{},...t.filters||{}}}
function IFi(t={}){let e=Number(rm(t.current_episodes,t.currentEpisodes,0)),r=Number(rm(t.total_episodes,t.totalEpisodes,0));if(r>0&&e>0&&e<r)return`\u66F4\u65B0\u81F3 ${e} / ${r}`;if(r>0)return`\u5168 ${r} \u96C6`;let n=rm(t.release_year,t.releaseYear,t.datePublished);if(n)return String(n);let i=rm(t.bangumi_score,t.bangumiScore);return i!==void 0?String(i):""}
function cV(t={},e){let r=odt(rm(t.id,t.url,t["@id"]));return{vod_id:r?`/anime/${r}`:"",vod_name:Dy(t.title||t.name||""),vod_pic:KLr(rm(t.cover_url,t.coverUrl,t.image,t.pic,""),e),vod_remarks:IFi(t)}}
function SFi(t,e){let r=String(e||"").trim();return r?{sortBy:r,sortOrder:r==="title"?"asc":"desc"}:t==="recent"?{sortBy:"release_date",sortOrder:"desc"}:t==="ranking"?{sortBy:"bangumi_score",sortOrder:"desc"}:{sortBy:"title",sortOrder:"asc"}}
function cdt(t={}){return String(t.year||"").trim()==="older"||String(t.older||"").trim()==="1"}
function udt({tid:t="all",page:e=1,extend:r={},searchTerm:n=""}={}){let{sortBy:i,sortOrder:s}=SFi(t,rm(r.sort,r.by)),a=Number.parseInt(String(r.year||""),10),o=String(r.finished??"").trim();return{search_term:n||null,page_number:e,items_per_page:gA,sort_by:i,sort_order:s,filter_type_id:null,filter_meta_tags:r.tag?[String(r.tag)]:null,filter_is_finished:o===""?null:o==="1",filter_format:r.format||null,filter_release_year:!cdt(r)&&Number.isFinite(a)?a:null,filter_only_published:!0}}
function wFi(t,e={}){let r=new URLSearchParams;t>1&&r.set("page",String(t)),e.format&&r.set("format",String(e.format)),String(e.finished??"").trim()&&r.set("finished",String(e.finished)),cdt(e)?r.set("older","1"):e.year&&r.set("year",String(e.year)),e.tag&&r.set("tag",String(e.tag));let n=String(rm(e.sort,e.by)||"").trim();n&&n!=="title"&&r.set("sort",n);let i=r.toString();return`/browse${i?`?${i}`:""}`}
function sdt(t,e){let r={"User-Agent":VI.ua};try{let n=new URL(t).hostname;if(n.endsWith("pan.wo.cn")||n.endsWith("moedot.net"))return r}catch{return r}return r.Referer=`${e}/`,r.Origin=e,r}
async function yA(t,e,r={}){let n=/^https?:\/\//i.test(e)?e:adt(e,t),i=await we({url:n,method:"get",timeout:r.timeout||VI.timeout,responseType:"text",transformResponse:[s=>s],validateStatus:()=>!0,proxy:false,headers:{"User-Agent":VI.ua,Referer:r.referer||`${t}/`,"Accept-Language":"zh-CN,zh;q=0.9",...r.headers||{}}});if(i.status<200||i.status>=300)throw new Error(`HTTP ${i.status}`);return String(i.data||"")}
// 2026-12-24：站点把后端 Supabase 从 api.xifanacg.com 迁到故障转移池，旧域名已 TLS reset。
// 前端 chunks 里的 sp 池 = [supa.xifanacg.com, api2.xifandm.net, rzmsnqblptbceicadbyd.galentwww.cn]，
// 实测只有 galentwww.cn 可达（search_animes / issue-web-playback 均 200），key 通用。
// 因此把可用池按当前可达性排前，并在请求层逐域名故障转移，避免硬编码单点失效。
var API_KEY="sb_publishable_OBIVAWACIX6lPXrO98_z24_HcsmalkA";
var API_POOL=["https://rzmsnqblptbceicadbyd.galentwww.cn","https://supa.xifanacg.com","https://api2.xifandm.net","https://api.xifanacg.com"];
function zLr(t){let e=String(t||"").match(/["'](https?:\/\/[^"'\s\\]+)["']\s*,\s*["'](sb_publishable_[A-Za-z0-9_-]+)["']/);return e?{url:e[1].replace(/\/+$/,""),key:e[2]}:null}
var apiDeadUntil=0;
async function CFi(t){if(Date.now()<apiDeadUntil)throw new Error("API \u57DF\u540D\u5DF2\u77E5\u4E0D\u53EF\u8FBE");let seen=new Set(),urls=[];for(let u of API_POOL){if(u&&!seen.has(u)){seen.add(u);urls.push(u.replace(/\/+$/,""))}}return{urls,key:API_KEY}}
async function TFi(t){let e=HI.get(t);(!e||e.expiresAt<=Date.now())&&(e={promise:CFi(t),expiresAt:Date.now()+xFi},HI.set(t,e));try{return await e.promise}catch(r){throw HI.get(t)===e&&HI.delete(t),r}}
async function JLr(t,e,r){if(Date.now()<apiDeadUntil)throw new Error("API \u57DF\u540D\u5DF2\u77E5\u4E0D\u53EF\u8FBE");let i=await TFi(t),lastErr=null,netFail=!1;for(let u of i.urls||[]){try{let s=await we({url:`${u}/${e}`,method:"post",data:r,timeout:6e3,validateStatus:()=>!0,proxy:false,headers:{apikey:i.key,Authorization:`Bearer ${i.key}`,"Content-Type":"application/json",Origin:t,Referer:`${t}/`,"User-Agent":VI.ua}});if(s.status>=200&&s.status<300)return s.data;lastErr=new Error(`API ${e} HTTP ${s.status}`)}catch(err){lastErr=err;if(/ECONNRESET|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|timeout|socket hang/i.test(String(err?.message||err)))netFail=!0}}if(netFail&&(i.urls||[]).length<=1)apiDeadUntil=Date.now()+2*60*1e3;throw lastErr||new Error(`API ${e} \u5168\u90E8\u57DF\u540D\u4E0D\u53EF\u8FBE`)}
async function _3e(t,e,r){return JLr(t,`rest/v1/rpc/${e}`,r)}
async function RFi(t,e,r){return JLr(t,`functions/v1/${e}`,r)}
function XLr(t){let e=ot(t||""),r=[];return e('script[type="application/ld+json"]').each((n,i)=>{try{let s=JSON.parse(e(i).text()||"{}");Array.isArray(s?.["@graph"])?r.push(...s["@graph"]):r.push(s)}catch{}}),r}
function NFi(t,e){return XLr(t).find(r=>{let n=r?.["@type"],i=String(r?.url||r?.["@id"]||"");return(n==="TVSeries"||n==="Movie")&&i.includes(`/anime/${e}`)})||{}}
function YLr(t,e){let r="";return t("dt").each((n,i)=>{if(Dy(t(i).text())===e)return r=Dy(t(i).next("dd").text()),!1}),r}
function DFi(t,e){let r=0;for(let n=e-1;n>=0&&t[n]==="\\";n-=1)r+=1;return r}
function kFi(t){return JSON.parse(String(t||"").replace(/\\"/g,'"').replace(/\\\\/g,"\\"))}
function lV(t,e){let r=String(t||""),n=`\\"${e}\\":`,i=`"${e}":`,s=r.indexOf(n),a=!0;if(s<0&&(s=r.indexOf(i),a=!1),s<0)return[];let o=r.indexOf("[",s);if(o<0)return[];let c=0,u=!1,l=!1;for(let x=o;x<r.length;x+=1){let d=r[x];if(a&&d==='"'&&DFi(r,x)%4===1){u=!u;continue}if(!a){if(l){l=!1;continue}if(d==="\\"&&u){l=!0;continue}if(d==='"'){u=!u;continue}}if(!u){if(d==="[")c+=1;else if(d==="]"&&(c-=1,c===0)){let f=r.slice(o,x+1);try{return a?kFi(f):JSON.parse(f)}catch{return[]}}}}return[]}
function PFi(t,e){let r=XLr(t).find(i=>i?.["@type"]==="ItemList")||{};return(Array.isArray(r.itemListElement)?r.itemListElement:[]).map(i=>cV(i?.item||i,e)).filter(i=>i.vod_id&&i.vod_name)}
function OFi(t,e){let r=String(t||"").match(/当前已选[\s\S]{0,120}?共[\s\S]{0,40}?(\d+)[\s\S]{0,40}?部/);return r?Number(r[1]):e}
function BFi(t,e){let r=e;for(let n of String(t||"").matchAll(/[?&]page=(\d+)/g))r=Math.max(r,Number(n[1]));return Math.max(1,r)}
function MFi(t,e){let r=ot(t||""),n=[];return r(`a[href*="/anime/${e}/play/"]`).each((i,s)=>{let o=(r(s).attr("href")||"").match(/\/play\/(\d+)(?:\?source=([^&#]+))?/);if(!o)return;let c=Number(o[1]),u=WLr(r(s).text())||`\u7B2C ${n.length+1} \u96C6`;!c||n.some(l=>l.id===c)||n.push({id:c,title:u,episode_number:n.length+1})}),n.length?[{code:"xfxf1",name:"\u7A00\u996D\u65B0\u756A\u4E3B\u7EBF-1",episodes:n}]:[]}
function LFi(t,e){let r=Number(t?.episode_number||e+1),n=Number.isInteger(r)?String(r).padStart(2,"0"):String(e+1).padStart(2,"0"),i=WLr(t?.title||"");return i?`\u7B2C ${n} \u96C6 ${i}`:`\u7B2C ${n} \u96C6`}
function UFi(t,e,r,n){let i=[],s=[];for(let a of t||[]){let c=(Array.isArray(a?.episodes)?a.episodes:[]).map((u,l)=>{let x=Number(u?.id||0);if(!x)return"";let d=EFi({animeId:Number(e),episodeId:x,sourceId:Number(a.id)||void 0,sourceCode:a.code||"",sourceName:a.name||"",vodName:r,referer:n});return`${LFi(u,l)}$${d}`}).filter(Boolean);c.length&&(i.push(Dy(a.name||a.code||`\u7EBF\u8DEF${i.length+1}`)),s.push(c.join("#")))}return{vod_play_from:i.join("$$$"),vod_play_url:s.join("$$$")}}
async function $Fi(t,e){return{}}
async function FFi(t,e){let r=await mA(t.server);try{let n=await _3e(r,"search_animes",udt({tid:"recent",page:1,extend:{by:"release_date"}}));return{class:GLr,filters:QLr,list:(Array.isArray(n)?n:[]).map(i=>cV(i,r)).filter(i=>i.vod_id&&i.vod_name)}}catch(n){console.error("xifannext home failed:",n.message,"-> SSR fallback");let f=await ssrFallback(r,"recent",1,{});return{class:GLr,filters:QLr,list:f.list}}}
function I3e(t,e){return(Array.isArray(t)?t:[]).map(r=>cV(r,e)).filter(r=>r.vod_id&&r.vod_name)}
function qFi(t){let e=new Set;return t.filter(r=>!r.vod_id||e.has(r.vod_id)?!1:(e.add(r.vod_id),!0))}
function ZLr(t,e,r){let n=I3e(t,r);return{list:e>1?[]:n,page:e,pagecount:1,limit:gA,total:n.length}}
async function jFi(t,e,r){if(cdt(r)){let o=await yA(t,wFi(e,r)),c=PFi(o,t),u=OFi(o,c.length),l=BFi(o,Math.ceil(u/gA)||e);return{list:c,page:e,pagecount:l,limit:gA,total:u}}let n=await _3e(t,"search_animes",udt({tid:"all",page:e,extend:r})),i=Array.isArray(n)?n:[],s=I3e(i,t),a=Number(i[0]?.total_count||s.length);return{list:s,page:e,pagecount:Math.max(1,Math.ceil(a/gA)),limit:gA,total:a}}
async function HFi(t,e,r){let n=await yA(t,"/recent"),i=Number(rm(r.days,7)),s=lV(n,"windows"),a=s.find(o=>Number(o?.days)===i)||s[0]||{};return ZLr(a.items||[],e,t)}
async function VFi(t,e,r){let n=String(rm(r.kind,"trending_week")).trim()||"trending_week",i=String(rm(r.section,"all")).trim()||"all",s=await yA(t,`/rankings?kind=${encodeURIComponent(n)}`),a=lV(s,"sections"),o=a.find(c=>String(c?.key||"")===i)||a[0]||{};return ZLr(o.items||[],e,t)}
async function GFi(t,e,r){let n=await yA(t,"/schedule"),i=String(r.weekday??"").trim(),s=lV(n,"schedule"),a=i===""?qFi(s.flatMap(o=>I3e(o?.animes||[],t))):I3e((s.find(o=>String(o?.weekday)===i)||{}).animes||[],t);return{list:e>1?[]:a,page:e,pagecount:1,limit:gA,total:a.length}}
async function QFi(t,e){let r=await mA(t.server),n=String(t.body?.id||t.body?.tid||"all"),i=Math.max(1,Number(t.body?.page||t.body?.pg||1)),s=_Fi(t.body||{});try{return n==="recent"?await HFi(r,i,s):n==="ranking"?await VFi(r,i,s):n==="schedule"?await GFi(r,i,s):await jFi(r,i,s)}catch(a){return console.error("xifannext category failed:",a.message,"-> SSR fallback"),await ssrFallback(r,n,i,s)}}

// 2026-12-22：api.xifanacg.com 已 ECONNRESET， Supabase RPC 全部不可用。
// 站点 next.xifanacg.com 的 SSR 页面（/browse /recent /rankings /schedule）仍正常，
// 且内嵌 JSON-LD ItemList（PFi 可解析），故 API 失败时回退到 SSR 解析。
async function ssrFallback(r,kind,page,extend={}){
    try{
        let base=String(r||v3e).replace(/\/+$/,""),p;
        if(kind==="recent")p="/recent";
        else if(kind==="ranking")p="/rankings";
        else if(kind==="schedule")p="/schedule";
        else p=wFi(Math.max(1,Number(page)||1),extend||{});
        let html=await yA(base,p),list=PFi(html,base),total=OFi(html,list.length),pagecount=BFi(html,Math.max(1,Math.ceil(total/gA)));
        return{list,page:Math.max(1,Number(page)||1),pagecount,limit:gA,total};
    }catch(e){console.error("xifannext ssrFallback failed:",e.message);return{list:[],page:Math.max(1,Number(page)||1),pagecount:1,limit:gA,total:0}}
}
async function zFi(t,e){let r=await mA(t.server),n=String(t.body?.wd||"").trim(),i=Math.max(1,Number(t.body?.page||t.body?.pg||1));if(!n)return{page:i,pagecount:1,limit:gA,total:0,list:[]};try{let s=[];if(i===1){let a=await _3e(r,"suggest_animes",{q:n,lim:20});s=(Array.isArray(a)?a:[]).map(o=>cV(o,r)).filter(o=>o.vod_id&&o.vod_name)}if(!s.length){let a=await _3e(r,"search_animes",udt({page:i,searchTerm:n}));s=(Array.isArray(a)?a:[]).map(o=>cV(o,r)).filter(o=>o.vod_id&&o.vod_name)}return{page:i,pagecount:s.length?i+1:1,limit:gA,total:s.length,list:s}}catch(a){return console.error("xifannext search failed:",a.message),{page:i,pagecount:1,limit:gA,total:0,list:[]}}}
async function YFi(t,e){let r=await mA(t.server),n=t.body?.id,i=(Array.isArray(n)?n:String(n||"").split(",")).map(odt).filter(Boolean),s=[];for(let a of i){let o=`/anime/${a}`;try{let c=await yA(r,o),u=ot(c),l=NFi(c,a),x=Dy(l.name||u("h1").first().text()),d=lV(c,"sources"),f=d.length?d:MFi(c,a),p=UFi(f,a,x,o);s.push({vod_id:o,vod_name:x,vod_pic:KLr(l.image||u("img[alt]").first().attr("src")||"",r),vod_remarks:l.numberOfEpisodes?`\u5168 ${l.numberOfEpisodes} \u96C6`:"",vod_content:Dy(l.description||""),vod_director:YLr(u,"\u5BFC\u6F14"),vod_actor:YLr(u,"\u58F0\u4F18"),vod_year:String(l.datePublished||"").slice(0,4),vod_area:Dy(l.countryOfOrigin||""),vod_class:Array.isArray(l.genre)?l.genre.join(","):Dy(l.genre||""),...p})}catch(c){console.error("xifannext detail failed:",a,c.message)}}return{list:s}}
async function KFi(t,e){let r=await mA(t.server),n=String(t.body?.id||"").trim(),i=vFi(n),s=odt(i.animeId||i.referer||n),a=Number(i.episodeId||(n.match(/\/play\/(\d+)/)||[])[1]||0),o=String(i.sourceCode||(()=>{try{return new URL(n,r).searchParams.get("source")||""}catch{return""}})()).trim();if(!a){let u=/^https?:\/\//i.test(n)?n:"";return{parse:/\.(?:m3u8|mp4)(?:[?#]|$)/i.test(u)?0:1,url:u,header:sdt(u,r)}}let c=s?`${r}/anime/${s}/play/${a}${o?`?source=${encodeURIComponent(o)}`:""}`:"";try{let u=Number(i.sourceId||0);if(!u&&s){let p=await yA(r,`/anime/${s}`),h=lV(p,"sources"),m=o?h.find(g=>g.code===o):h.find(g=>g.episodes?.some(y=>Number(y.id)===a));u=Number(m?.id||0)}if(!Number.isSafeInteger(u)||u<=0)throw new Error("\u672A\u627E\u5230\u64AD\u653E\u7EBF\u8DEF");let l=await RFi(r,"issue-web-playback",{action:"fallback",episode_id:a,source_id:u}),x=Array.isArray(l?.candidates)?l.candidates:[],d=x.find(p=>Number(p.source_id)===u)||x.find(p=>o&&p.source_code===o),f=String(d?.url||l?.url||"").trim();if(!l?.ok||!/^https?:\/\//i.test(f))throw new Error("\u672A\u53D6\u5F97\u64AD\u653E\u5730\u5740");return{parse:0,url:f,header:sdt(f,r)}}catch(u){return console.error("xifannext play failed:",a,u.message),{parse:1,url:c,header:sdt(c,r)}}}
var eUr={meta:{key:VI.key,name:"\u300C\u76F4\u300D\u7A00\u996D",type:3},api:async t=>{t.post("/init",$Fi),t.post("/home",FFi),t.post("/category",QFi),t.post("/detail",YFi),t.post("/play",KFi),t.post("/search",zFi)},check:mA};

export default {
    meta: {key: 'xifannext', name: "稀饭", type: 3},
    api: async (fastify) => {
        await eUr.api(fastify);
        if (typeof eUr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await eUr.check(request.server)}));
        }
    },
};
