/**
 * 星芽（xingya）— 从上游包移植，按其 bundle 内实现重写为本项目 spider 契约。
 * 依赖：douer-kit.js 提供请求层（we/OV）、cheerio（ot）、文本工具（k0/pr/XI/jN）与网盘解析（ur/xr/lr）。
 */
import {we, ot, k0, pr, XI, jN, OV, Y3e, ur, xr, lr, zx, Oi, He, req_} from './douer-kit.js';

var tdt=He(req_("node:crypto"),1);
var rdt="https://app.whjzjx.cn",J$i="https://u.shytkjgs.com/user/v3/account/login",X$i="B@ecf920Od8A4df7",Z$i="okhttp/4.10.0",edt=24,b3e="",oV=null;
function eFi(t){return tdt.default.createHash("md5").update(String(t??"")).digest("hex")}
function tFi(t){let e=tdt.default.createCipheriv("aes-128-ecb",Buffer.from(X$i,"utf8"),null);return Buffer.concat([e.update(String(t),"utf8"),e.final()]).toString("base64")}
function E3e(t={}){let e={"User-Agent":Z$i,platform:"1",version_name:"3.9.2",Referer:`${rdt}/`};return b3e&&(e.Authorization=b3e),{...e,...t}}
async function rFi(){try{let t=Date.now(),e={first_install_time:t,last_update_time:t,install_first_open:!0,package_name:"com.jz.xydj",device:eFi(String(t)),timestamp:t},r=tFi(JSON.stringify(e)),n=await we.post(J$i,r,{headers:E3e({"Content-Type":"application/json; charset=utf-8"}),transformRequest:[i=>i]});b3e=String(n.data?.data?.token||"")}catch(t){console.error("XingYa init failed:",t.message||t)}}
async function nFi(t,e){return await ndt(),{}}
async function ndt(){if(!b3e){if(!oV){let t=rFi().finally(()=>{oV===t&&(oV=null)});oV=t}await oV}}
function Od(t){return String(t??"").replace(/\s+/g," ").trim()}
function Ny(t){return Array.isArray(t)?t:[]}
function jLr(t={}){return{vod_id:String(t.id??""),vod_name:Od(t.title),vod_pic:Od(t.cover_url),vod_remarks:t.total?`${t.total}\u96C6`:Od(t.score_str)}}
function iFi(t){let e={};for(let r of Ny(t?.list)){let n=String(r.id??"").trim();if(!n)continue;let i=[],s=Ny(r.alg_class).map(o=>{let c=Od(o.class_name),u=String(o.id??"").trim();return c==="\u5168\u90E8"||u==="0"?{n:"\u5168\u90E8",v:""}:{n:c,v:u}}).filter(o=>o.n),a=Ny(r.first_level_ranking).map(o=>({n:Od(o.name),v:String(o.id??"")})).filter(o=>o.n&&o.v);s.length&&i.push({key:"class",name:"",init:"",value:s}),a.length&&i.push({key:"rank",name:"",init:"1",value:a}),i.length&&(e[n]=i)}return e}
async function A3e(t,e={}){return await ndt(),(await we.get(`${rdt}${t}`,{...e,headers:{...E3e(),...e.headers||{}}})).data||{}}
async function sFi(t,e={}){return await ndt(),(await we.post(`${rdt}${t}`,e,{headers:E3e()})).data||{}}
async function aFi(t,e){try{let n=(await A3e("/cloud/v2/theater/classes")).data||{};return{class:Ny(n.list).filter(s=>!String(s.show_type||"").includes("Bookstore")).map(s=>({type_id:String(s.id??""),type_name:Od(s.class_name)})).filter(s=>s.type_id&&s.type_name),filters:iFi(n)}}catch(r){return console.error("XingYa home failed:",r.message||r),{class:[],filters:{}}}}
async function oFi(t,e){try{let r=String(t.body?.id||""),n=Math.max(parseInt(t.body?.page||1,10)||1,1),i=t.body?.filters||t.body?.extend||{},s=[];if(r==="9"){if(n>1)return{page:n,pagecount:1,limit:0,total:0,list:[]};let o=i.rank||"1",c=await A3e(`/cloud/v1/first_level_ranking/detail?id=${encodeURIComponent(o)}`);s=Ny(c.data?.list)}else{let o=i.class||"0",c=await A3e("/cloud/v2/theater/home_page",{params:{theater_class_id:r,class2_ids:o,type:1,page_num:n,page_size:edt}});s=Ny(c.data?.list).map(u=>u.theater||u)}let a=s.map(jLr).filter(o=>o.vod_id&&o.vod_name);return{page:n,pagecount:a.length>=edt?n+1:n,limit:r==="9"?a.length:edt,total:a.length,list:a}}catch(r){return console.error("XingYa category failed:",r.message||r),{page:1,pagecount:1,limit:0,total:0,list:[]}}}
async function cFi(t,e){try{let r=Array.isArray(t.body?.id)?t.body.id[0]:t.body?.id,n=String(r||"");if(!n)return{list:[]};let s=(await A3e("/v2/theater_parent/detail",{params:{theater_parent_id:n}})).data||{},a={vod_id:n,vod_name:Od(s.title),vod_pic:Od(s.cover_url),type_name:Ny(s.desc_tags).map(Od).filter(Boolean).join(","),vod_content:Od(s.introduction),vod_play_from:"",vod_play_url:""},o=Ny(s.theaters).map((c,u)=>{let l=c.num||`\u7B2C${u+1}\u96C6`,x=Od(c.son_video_url);return x?`${l}$${x}`:""}).filter(Boolean).join("#");return o&&(a.vod_play_from="\u661F\u82BD",a.vod_play_url=o),{list:[a]}}catch(r){return console.error("XingYa detail failed:",r.message||r),{list:[]}}}
async function uFi(t,e){return{url:Od(t.body?.id),header:E3e(),parse:0}}
async function lFi(t,e){try{let r=Od(t.body?.wd),n=Math.max(parseInt(t.body?.page||1,10)||1,1);if(!r)return{page:n,pagecount:1,list:[]};let i=await sFi("/v3/search",{text:r}),s=Ny(i.data?.theater?.search_data).map(jLr).filter(a=>a.vod_id&&a.vod_name);return{page:n,pagecount:1,list:s}}catch(r){return console.error("XingYa search failed:",r.message||r),{page:1,pagecount:1,list:[]}}}
var HLr={meta:{key:"xingya",name:"\u300C\u76F4\u300D\u661F\u82BD",type:3},api:async t=>{t.post("/init",nFi),t.post("/home",aFi),t.post("/category",oFi),t.post("/detail",cFi),t.post("/play",uFi),t.post("/search",lFi)}};

export default {
    meta: {key: 'xingya', name: "星芽", type: 3},
    api: async (fastify) => {
        await HLr.api(fastify);
        if (typeof HLr.check === 'function') {
            fastify.get('/test', async (request) => ({ok: true, url: await HLr.check(request.server)}));
        }
    },
};
