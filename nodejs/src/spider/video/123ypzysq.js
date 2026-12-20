/**
 * 123社区（123ypzysq）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi} from './douer-kit.js';
import {defaultPosterHandler, defaultPosterUrl} from '../../util/poster-asset.js';

async function mr(t,e){return{}}
var G8r="https://pan1.me";
function H8r(t,e){return Object.prototype.hasOwnProperty.call(t||{},e)}
function Q8r(t){return String(t||"").trim().replace(/\/+$/,"")||G8r}
var z8r=async(t,e,r)=>{let n=await t.db.getObjectDefault("/123ypzysq",{});if(H8r(n,e))return n[e];let i=t.config?.["123ypzysq"]||{};return H8r(i,e)?i[e]:r},Abi=async t=>Q8r(await z8r(t,"url",G8r)),Ebi=async t=>String(await z8r(t,"cookie","")||"").trim(),Xit=async t=>({url:await Abi(t),cookie:await Ebi(t)}),V8r=async(t,e,r)=>{await t.db.push(`/123ypzysq/${e}`,r)},vbi=async t=>{await t.db.delete("/123ypzysq")};
var V0e="https://pan1.me",_bi=["CATPAW_123YPZYSQ_COOKIE","PAN1_ME_COOKIE","YPZYSQ_COOKIE"],Ibi="Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",Sbi=/https?:\/\/[A-Za-z0-9._~:/?#[\]@!$&'()*+,;=%-]+/g,wbi=/(?:www\.)?(?:123684\.com|123865\.com|123912\.com|123pan\.com|123pan\.cn|123592\.com)/i,J8r=[{type_id:"2",type_name:"\u7535\u5F71"},{type_id:"48",type_name:"\u7535\u89C6\u5267"},{type_id:"37",type_name:"\u52A8\u6F2B"},{type_id:"52",type_name:"\u7EFC\u827A"},{type_id:"56",type_name:"4K\u539F\u76D8"}],Y8r=["\u54C8\u54C8\uFF0C\u4E0D\u9519\u54E6\uFF01","\u4E0D\u9519\u7684\u5E16\u5B50\uFF01","\u975E\u5E38\u68D2\uFF01\uFF01\uFF01","\u611F\u8C22\u5206\u4EAB,\u592A\u68D2\u4E86\uFF01","\u8FD9\u4E0D\u6B63\u662F\u6211\u82E6\u82E6\u5BFB\u627E\u7684\u8D44\u6E90\u5417\uFF01","\u597D\u4EBA\u4E00\u80CE\u751F\u5341\u4E2A\uFF01","\u770B\u5B8C\u697C\u4E3B\u7684\u8FD9\u4E2A\u5E16\u5B50\u4EE5\u540E\uFF0C\u6211\u7684\u5FC3\u4E45\u4E45\u4E0D\u80FD\u5E73\u9759\uFF0C\u9707\u64BC\u554A\uFF01","\u4E3A\u4EC0\u4E48\u4F1A\u6709\u5982\u6B64\u597D\u7684\u5E16\u5B50\uFF01","\u864E\u8EAF\u4E00\u9707\uFF0C\u4E09\u5206\u8D70\u4EBA\u3002","\u6E2F\uFF0C\u662F\u4E00\u79CD\u7F8E\u5FB7\u3002","\u6D41\u6C13\u5E76\u4E0D\u53EF\u6015\uFF0C\u53EF\u6015\u7684\u662F\u6D41\u6C13\u6709\u6587\u5316\u3002","\u597D\u4EBA\u4E00\u80CE\u751F10086\u4E2A"];
function Y2(t){return String(t||"").replace(/\s+/g," ").trim()}
async function est(t){let e=await Xit(t.server).catch(()=>({url:V0e,cookie:""})),r=String(e.url||V0e).trim().replace(/\/+$/,""),n=_bi.map(i=>process.env[i]).find(Boolean);return{baseUrl:r||V0e,cookie:String(e.cookie||n||"").trim()}}
function Cbi(t,e=!1){let r={"User-Agent":Ibi,Referer:t.baseUrl,Accept:"text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8","Accept-Language":"zh-CN,zh;q=0.9,en;q=0.8"};return e&&(r.Origin=t.baseUrl,r["X-Requested-With"]="XMLHttpRequest",r["Content-Type"]="application/x-www-form-urlencoded"),t.cookie&&(r.Cookie=t.cookie),r}
function X8r(t,e=V0e){let r=String(t||"").trim();return r?new URL(r,e).toString():""}
async function xj(t,e,r,n={}){let i=await we.request({url:X8r(t,r.baseUrl),method:n.method||"GET",headers:Cbi(r,n.ajax),data:n.data||void 0});return String(i?.data||"")}
function Z8r(t){let e=String(t||"");return e.match(/thread-(\d+)/)?.[1]||e.match(/^\d+$/)?.[0]||""}
function eCr(t,poster=""){let e=ot(t),r=[];return e("li.media.thread.tap").each((n,i)=>{let s=e(i),a=s.find('a[href*="thread-"]').first(),o=Y2(a.text()),c=s.attr("data-tid")||Z8r(a.attr("href"));if(!o||!c)return;let u=Y2(s.find(".date.text-grey").text()),l=s.find("a.badge.badge-pill.badge-dark").map((x,d)=>Y2(e(d).text())).get().filter(Boolean).join(" / ");r.push({vod_id:c,vod_name:o,vod_pic:poster,vod_remarks:[l,u].filter(Boolean).join(" \xB7 "),topRightRemarks:l})}),{$:e,list:r}}
function tCr(t,e,r,n){let i=String(n||"").replace(/[.*+?^${}()|[\]\\]/g,"\\$&"),s=r==="search"?new RegExp(`search-${i}-(\\d+)\\.htm`):new RegExp(`forum-${i}-(\\d+)\\.htm`),a=Number.parseInt(e,10)||1;return t("a[href]").each((o,c)=>{let u=String(t(c).attr("href")||""),l=Number.parseInt(u.match(s)?.[1]||"",10);Number.isFinite(l)&&(a=Math.max(a,l))}),a}
function Tbi(){return Y8r[Math.floor(Math.random()*Y8r.length)]}
async function Rbi(t,e,r){if(r.cookie)try{let n=new URLSearchParams({doctype:"1",return_html:"1",quotepid:"0",message:Tbi()}).toString();await xj(`/?post-create-${t}-1.htm`,e,r,{method:"POST",ajax:!0,data:n}),await new Promise(i=>setTimeout(i,500))}catch(n){console.warn("[123ypzysq] \u81EA\u52A8\u56DE\u590D\u5931\u8D25:",n?.message||n)}}
function K8r(t){return Y2(t).match(/(?:提取码|访问码|密码|code)[：:\s]*([A-Za-z0-9]{4})/i)?.[1]||""}
function Nbi(t){return String(t||"").replace(/&amp;/g,"&").replace(/[)\]）】,，。；;\s]+$/g,"").trim()}
function Dbi(t,e){try{let r=new URL(t);return r.searchParams.has("pwd")||r.searchParams.set("pwd",e),r.toString()}catch{let n=t.includes("?")?"&":"?";return`${t}${n}pwd=${encodeURIComponent(e)}`}}
function W8r(t,e){let r=Nbi(t);return wbi.test(r)?e?Dbi(r,e):r:""}
function kbi(t){let e=t(".alert.alert-success").length?t(".alert.alert-success"):t(".post, .message, body"),r=new Set;return e.each((n,i)=>{let s=t(i),a=s.text(),o=K8r(a);s.find("a[href]").each((c,u)=>{let l=t(u).attr("href"),x=K8r(t(u).parent().text())||o,d=W8r(l,x);d&&r.add(d)});for(let c of s.html()?.match(Sbi)||[]){let u=W8r(c,o);u&&r.add(u)}}),[...r]}
function Pbi(t,e,r,poster=""){let n={vod_id:e,vod_name:Y2(t(".movie-title").first().text())||Y2(t("h1, h2, .title").first().text())||"123\u4E91\u76D8\u8D44\u6E90",vod_pic:X8r(t(".movie-poster img").first().attr("src")||"",r)||poster,vod_content:Y2(t(".plot-content").first().text())};return t(".detail-label").each((i,s)=>{let a=Y2(t(s).text()),o=Y2(t(s).next().text());o&&(a.includes("\u5E74\u4EFD")&&(n.vod_year=o),a.includes("\u7C7B\u578B")&&(n.vod_type=o),a.includes("\u5BFC\u6F14")&&(n.vod_director=o),a.includes("\u4E3B\u6F14")&&(n.vod_actor=o))}),n}
async function Obi(t,e){return await mr(t,e),{}}
async function Bbi(t,e){return{class:J8r}}
async function Mbi(t,e){let r=String(t.body.id||J8r[0].type_id),n=Number.parseInt(t.body.page,10)||1,i=await est(t),s=await xj(`/?forum-${r}-${n}.htm`,t,i),{$:a,list:o}=eCr(s,defaultPosterUrl(t));return{page:n,pagecount:tCr(a,n,"forum",r),limit:o.length,total:o.length,list:o}}
async function Lbi(t,e){let r=Array.isArray(t.body.id)?t.body.id:[t.body.id],n=[],i=await est(t);for(let s of r){let a=Z8r(s);if(!a)continue;let o=await xj(`/?thread-${a}.htm`,t,i),c=ot(o);c(".alert.alert-warning").text().includes("\u8BF7\u56DE\u590D\u540E\u518D\u67E5\u770B")&&(await Rbi(a,t,i),o=await xj(`/?thread-${a}.htm`,t,i),c=ot(o));let u=Pbi(c,a,i.baseUrl,defaultPosterUrl(t)),l=kbi(c),x=l.length>0?await ur(l,t):null;x?.froms&&x?.urls&&(u.vod_play_from=x.froms,u.vod_play_url=x.urls,u.vod_links=x.links),!u.vod_content&&l.length>0&&(u.vod_content=`\u5171\u53D1\u73B0${l.length}\u4E2A123\u7F51\u76D8\u94FE\u63A5`),n.push(u)}return{list:n}}
async function Ubi(t,e){let r=String(t.body.wd||"").trim(),n=Number.parseInt(t.body.page,10)||1;if(!r)return{page:n,pagecount:1,list:[]};let i=encodeURIComponent(r),s=await est(t),a=await xj(`/?search-${i}-${n}.htm`,t,s),{$:o,list:c}=eCr(a,defaultPosterUrl(t));return{page:n,pagecount:tCr(o,n,"search",i),limit:c.length,total:c.length,list:c}}
async function $bi(t,e){try{let r=t.server.prefix,n={},i=await t.server.inject().post(`${r}/home`);if(n.home=i.json(),n.home?.class?.length){i=await t.server.inject().post(`${r}/category`).payload({id:n.home.class[0].type_id,page:1,filter:!0,filters:{}}),n.category=i.json();let s=n.category?.list?.[0];s?.vod_id&&(i=await t.server.inject().post(`${r}/detail`).payload({id:s.vod_id}),n.detail=i.json())}return i=await t.server.inject().post(`${r}/search`).payload({wd:"\u4ED9\u9006",page:1}),n.search=i.json(),n}catch(r){return console.error(r),e.code(500),{err:r.message,tip:"check debug console output"}}}
var rCr={meta:{key:"123ypzysq",name:"\u300C\u76D8\u300D123\u793E\u533A",type:3},api:async t=>{t.post("/init",Obi),t.post("/home",Bbi),t.post("/category",Mbi),t.post("/detail",Lbi),t.post("/play",xr),t.post("/search",Ubi),t.get("/proxy/:site/:what/:flag/:shareId/:fileId/:end",lr),t.get("/test",$bi)}};

export default {
    meta: {key: '123ypzysq', name: "123社区", type: 3},
    api: async (fastify) => {
        await rCr.api(fastify);
        fastify.get('/poster.jpg', defaultPosterHandler);
        if (typeof rCr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await rCr.check(request.server)}));
        }
    },
};
