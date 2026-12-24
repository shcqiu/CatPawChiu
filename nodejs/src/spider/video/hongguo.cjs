/**
 * 红果短剧（hongguo）— 移植豆儿 2026-12-13 bundle 的 hongguo 模块
 *
 * 本文件由 tools/build-hongguo.cjs 从豆儿包生成，勿手改。
 * 外部只补三个垫片：esbuild 的 __toESM(He)、axios 实例(we)、Node 内置模块。
 */
const axios = require('axios');
const https = require('https');
const http = require('http');

// 对齐 util/req.js：keepAlive + 宽松 TLS + 忽略环境代理（红果 CDN 走本机代理会 400）
const req = axios.create({
    httpsAgent: new https.Agent({keepAlive: true, keepAliveMsecs: 1000, maxSockets: 96, maxFreeSockets: 32, rejectUnauthorized: false}),
    httpAgent: new http.Agent({keepAlive: true, keepAliveMsecs: 1000, maxSockets: 96, maxFreeSockets: 32}),
    proxy: false,
});
const we = req;
// esbuild 的 __toESM(x, 1)：Node 内置模块包成 { default: x }
const He = (m) => (m && m.__esModule) ? m : {default: m};

var Es=He(require("node:crypto"),1),Omt=require("node:zlib"),UGr=require("node:stream");var $Gr="https://hongguoduanju.com",Ues=24,uS=1024*1024,FGr=180*1e3,lS=new Map,$es=new Map,Fes=new Map,qes=new Map,Tz=[{type_id:"human",type_name:"\u771F\u4EBA\u5267",route:"real-drama"},{type_id:"comic",type_name:"\u6F2B\u5267",route:"comic-drama"},{type_id:"ai",type_name:"AI\u5267",route:"ai-drama"},{type_id:"rank_hot",type_name:"\u7EA2\u679C\u70ED\u64AD\u699C",rank:"hot-drama"},{type_id:"rank_human",type_name:"\u771F\u4EBA\u5267\u70ED\u64AD\u699C",rank:"hot-real-drama"},{type_id:"rank_comic",type_name:"\u6F2B\u5267\u70ED\u64AD\u699C",rank:"hot-comic-drama"},{type_id:"rank_ai",type_name:"AI\u5267\u70ED\u64AD\u699C",rank:"hot-ai-drama"}];function Pi(t){return String(t??"").trim()}function qGr(t){return Math.max(1,Number.parseInt(t,10)||1)}function jGr(t){return Pi(t).replace(/\\\//g,"/").replace(/&amp;/g,"&")}function jes(t){let e=jGr(t),r=e.match(/^https?:\/\/p\d+-reading-sign\.fqnovelpic\.com(\/novel-pic\/[^~?#]+)~[^?#]*\.heic(?:[?#].*)?$/i);return r?`https://p3-novel.byteimg.com${r[1]}~tplv-shrink:640:0.jpeg`:e}function Fm(t){try{return JSON.parse(t)}catch{return null}}async function fS(t,e,r,n=32){let i=t.get(e);if(i&&Date.now()-i.time<FGr)return i.value;let s={time:Date.now(),value:Promise.resolve().then(r)};for(t.delete(e),t.set(e,s);t.size>n;)t.delete(t.keys().next().value);try{return await s.value}catch(a){throw t.get(e)===s&&t.delete(e),a}}async function Dz(t,e={}){try{return await we.request({url:t,timeout:2e4,responseType:"text",...e,headers:{"User-Agent":tts,...e.headers},maxRedirects:e.redirect===!1?0:6,maxContentLength:9*1024*1024,transformResponse:[r=>r],validateStatus:()=>!0})}catch(r){throw new Error(`\u7EA2\u679C\u8BF7\u6C42\u5931\u8D25\uFF1A${r.code||"NETWORK_ERROR"}`)}}async function Bmt(t){let e=await Dz(t);if(e.status!==200)throw new Error(`\u7EA2\u679C\u63A5\u53E3\u8FD4\u56DE HTTP ${e.status}`);return e.data}function Mmt(t={}){let e=t?.video_data||t||{},r=e.tags||e.category_list||[],n=Array.isArray(r)?r.map(s=>s?.name||s).filter(Boolean):[],i=Number(e.episode_cnt||e.series_episode_info?.episode_cnt||0);return{vod_id:Pi(e.series_id||e.seriesId||e.id),vod_name:Pi(e.series_name||e.series_title||e.title||e.seriesTitle),vod_pic:jes(e.series_cover||e.cover||e.seriesCover),vod_remarks:Pi(e.episode_right_text)||(i?`\u5168${i}\u96C6`:""),vod_content:Pi(e.series_intro||e.description||e.intro),type_name:n.slice(0,5).join("/")}}async function HGr(t,e=1,r=""){if(r&&!/^[a-z0-9-]+$/.test(r))throw new Error("\u65E0\u6548\u7684\u7EA2\u679C\u5206\u7C7B");let n=`/category/${t}${r?`/${r}`:""}`,i=new URLSearchParams({...e>1?{page:String(e)}:{},__loader:"category_$",__ssrDirect:"true"});return fS(lS,n+i,async()=>{let s=Fm(await Bmt(`${$Gr}${n}?${i}`));if(!s?.isSuccess||!Array.isArray(s.recommendList))throw new Error("\u7EA2\u679C\u5206\u7C7B\u6570\u636E\u4E0D\u53EF\u7528");return s})}async function Hes(){let t=[...new Set(Tz.map(n=>n.route).filter(Boolean))],e=await Promise.all(t.map(n=>HGr(n))),r={};for(let n of Tz.filter(i=>i.route)){let s=(e[t.indexOf(n.route)].selectorList||[]).flatMap(a=>a.items||[]).filter(a=>/^[a-z0-9-]+$/.test(a.selector_item_id)&&a.show_name).map(a=>({n:a.show_name,v:a.selector_item_id}));r[n.type_id]=s.length?[{key:"genre",name:"\u5206\u7C7B",init:"",value:[{n:"\u5168\u90E8",v:""},...s]}]:[]}return{class:Tz.map(({type_id:n,type_name:i})=>({type_id:n,type_name:i})),filters:r}}function kGr(t,e,r){let n=r.map(Mmt).filter(s=>s.vod_id&&s.vod_name),i=t.pagination||{};return{page:Number(i.pageNum||e),pagecount:Number(i.totalPages||(n.length?e+1:e)),limit:Number(i.pageSize||Ues),total:Number(i.total??i.totalCount??n.length),list:n}}async function Ves(t){let e=t.body||{},r=Tz.find(a=>a.type_id===Pi(e.id))||Tz[0],n=qGr(e.page);if(r.rank){let a=new URLSearchParams({...n>1?{page:String(n)}:{},__loader:`rank_${r.rank}/page`,__ssrDirect:"true"}),o=await fS(lS,r.rank+a,async()=>{let u=await Bmt(`${$Gr}/rank/${r.rank}?${a}`);return Fm(u)||ats(u)}),c=o.content||o;if(!Array.isArray(c.rankList))throw new Error("\u7EA2\u679C\u699C\u5355\u6570\u636E\u4E0D\u53EF\u7528");return kGr(c,n,c.rankList)}let i=e.filters||e.extend||{},s=await HGr(r.route,n,Pi(i.genre));return kGr(s,n,s.recommendList)}async function Ges(t){let e=t.body?.id,r=Pi(Array.isArray(e)?e[0]:e);return/^\d+$/.test(r)?fS(lS,`detail:${r}`,()=>ezr(zGr,{series_id:r},{},t.server,"\u8BE6\u60C5\u83B7\u53D6",n=>{let i=n?.data?.video_data;if(!Array.isArray(i?.video_list))throw new Error("\u5267\u96C6\u8BE6\u60C5\u7ED3\u6784\u65E0\u6548");let s=[...new Set(i.video_list.filter(o=>/^\d+$/.test(Pi(o?.vid))).sort((o,c)=>Number(o.vid_index||0)-Number(c.vid_index||0)).map(o=>Pi(o.vid)))];if(!s.length)throw new Error("\u8BE6\u60C5\u6CA1\u6709\u6709\u6548\u5267\u96C6");let a=Mmt({...i,series_id:r,tags:Fm(i.category_schema)});return a.vod_actor=(Array.isArray(i.celebrities)?i.celebrities:[]).map(o=>Pi(o?.nickname)).filter(Boolean).join("/"),a.vod_play_from="\u7EA2\u679C",a.vod_play_url=s.map((o,c)=>`\u7B2C${c+1}\u96C6$${o}`).join("#"),{list:[a]}})):{list:[]}}async function zes(t){let e=Pi(t.body?.wd),r=qGr(t.body?.page);if(!e)return{page:r,pagecount:1,list:[]};let n=`search:${JSON.stringify(e)}:`,i=1,s;for(let[o,c]of lS){if(!o.startsWith(n)||Date.now()-c.time>=FGr)continue;let u=Number(o.slice(n.length));u>=i&&u<=r&&(i=u,s=c)}let a={offset:0};for(let o=i;o<=r;o+=1){let c=a,u=await(o===i&&s?s.value:fS(lS,`${n}${o}`,async()=>{let l=await Yes(e,c,t.server);for(let x of lS.keys())x.startsWith(n)&&Number(x.slice(n.length))>o&&lS.delete(x);return l}));if(o===r)return{page:r,pagecount:u.hasMore?r+1:r,list:u.list};if(!u.hasMore)return{page:r,pagecount:o,list:[]};a=u.cursor}}function Qes(t,e){let r=Date.now(),n=Math.floor(r/1e3),i,s,a;for(let o=0;o<32;o+=1)if(a=r+o,s=Lmt({...Fs,bookshelf_search_plan:"1",use_correct:"true",query:t,count:100,tab_type:11,...e,ts:n,_rticket:a}),i=`https://api5-normal-lq.fqnovel.com/reading/bookapi/search/tab/v?${s}`,ZGr(i,null,n)!==1)return{url:i,headers:{"x-khronos":String(n),"x-ss-req-ticket":String(a),"x-gorgon":Umt(s,null,n,Es.default.randomInt(65536)),"x-helios":XGr(n),"x-medusa":Ets(i,null,n),"x-ladon":O_e(n).toString("base64"),"x-argus":Mc(n).toString("base64"),"x-xs-from-web":"0","x-tt-request-tag":"t=0;n=0","sdk-version":"2","passport-sdk-version":"50561","x-vc-bdturing-sdk-version":"3.7.2.cn"}};throw new Error("\u7EA2\u679C\u641C\u7D22\u7B7E\u540D\u751F\u6210\u5931\u8D25")}async function Yes(t,e,r){await P_e(r);for(let n=0;n<2;n+=1){let i=Fs.device_id,{url:s,headers:a}=Qes(t,e),o=await Dz(s,{headers:a});if(o.status!==200)throw new Error(`\u7EA2\u679C\u641C\u7D22\u63A5\u53E3\u8FD4\u56DE HTTP ${o.status}`);if(!Pi(o.data)){if(n===0){await P_e(r,i);continue}throw new Error("\u7EA2\u679C\u641C\u7D22\u5931\u8D25\uFF08\u5DF2\u91CD\u8BD5\uFF09\uFF1A\u54CD\u5E94\u4F53\u4E3A\u7A7A")}let c=Fm(o.data);if(c?.code!==void 0&&Number.isFinite(Number(c.code))&&Number(c.code)!==0)throw new Error(`\u7EA2\u679C\u641C\u7D22\u5931\u8D25\uFF1A\u4E1A\u52A1\u7801 ${Number(c.code)}`);let u=Array.isArray(c?.search_tabs)?c.search_tabs.find(h=>Number(h?.tab_type)===11):null,l=u?.has_more===!0||Number(u?.has_more)===1;if(!u||!Array.isArray(u.data)&&!(u.data===null&&!l))throw new Error("\u7EA2\u679C\u641C\u7D22\u6570\u636E\u4E0D\u53EF\u7528");let x=(u.data||[]).flatMap(h=>{let m=Fm(h?.lynx_data)?.cell_data;return[h,...Array.isArray(m)?m:[]]}),d=[],f=new Set;for(let h of x)for(let m of Array.isArray(h?.video_data)?h.video_data:[]){if(!/^[1-9]\d*$/.test(Pi(m?.series_id)))continue;let g=Mmt({...m,title:m.title||h.search_high_light?.title?.text||h.cell_name,description:m.video_desc||m.sub_title||m.rec_text});!g.vod_name||f.has(g.vod_id)||(f.add(g.vod_id),d.push(g))}let p=Number(u.next_offset);return{list:d,hasMore:l,cursor:{offset:Number.isSafeInteger(p)&&p>e.offset?p:e.offset+100,search_id:Pi(u.search_id),passback:Pi(u.passback)}}}}function D_e(t){let e=Pi(t);return{1920:1080,1280:720,1024:576,960:540,854:480,640:360}[e]||Number(e.match(/(2160|1440|1080|720|576|540|480|360)/)?.[1]||0)}function Kes(t){return D_e(t)?`${D_e(t)}P`:Pi(t)||"\u81EA\u52A8"}async function VGr(t,e){return fS($es,t,async()=>{let r=tzr(await Pts(t,e),t),n=kts(r.fallback_api);if(!/^https?:\/\//.test(n))throw new Error("\u7EA2\u679C\u64AD\u653E\u63A5\u53E3\u4E3A\u7A7A");let s=Fm(await Bmt(n))?.video_info?.data||{},a=Ots(s.video_list);if(!a.length)throw new Error("\u7EA2\u679C\u6CA1\u6709\u53EF\u7528\u6E05\u6670\u5EA6");return{info:s,rows:a}},16)}async function Wes(t,e,r){return fS(Fes,`${t}|${e}`,async()=>{let{info:n,rows:i}=await VGr(t,r),s=i.find(u=>u.key===e)||i[0],a=jGr(s.item.main_url),o=Buffer.from(Pi(n.key_seed),"base64");if(o.length?a=Mts(a,o):/^https?:\/\//.test(a)||(a=Buffer.from(a,"base64").toString("utf8")),!/^https?:\/\//.test(a))throw new Error("\u7EA2\u679C\u64AD\u653E\u5730\u5740\u65E0\u6548");let c=s.item.spade_a?Bts(s.item.spade_a):null;if(c&&c.length!==16)throw new Error("\u7EA2\u679C\u5A92\u4F53\u5BC6\u94A5\u65E0\u6548");return{url:a,key:c}},16)}async function Jes(t){let e=Pi(t.body?.id);if(!/^\d+$/.test(e))throw new Error("\u7EA2\u679C\u5267\u96C6 ID \u65E0\u6548");let{rows:r}=await VGr(e,t.server),n=Pi(t.headers?.["x-forwarded-host"]||t.headers?.host).split(",")[0].trim(),i=Pi(t.headers?.["x-forwarded-proto"]||t.protocol).split(",")[0].trim()==="https"?"https":"http",a=`${n?`${i}://${n}`:t.server.address().url}${t.server.prefix}`;return{parse:0,url:r.flatMap(c=>[Kes(c.quality),`${a}/proxy/${e}/${encodeURIComponent(c.key)}/video.mp4`]),extra:{nodanmu:!0}}}async function Tmt(t,e,r){let n=await Dz(t.url,{responseType:"arraybuffer",headers:{Referer:"https://novel.snssdk.com/",Range:`bytes=${e}-${r}`}}),i=sts(n.headers,"content-range").match(/^bytes (\d+)-(\d+)\/(\d+)$/);if(n.status!==206||!i)throw new Error(`\u7EA2\u679C CDN \u4E0D\u652F\u6301 Range\uFF1AHTTP ${n.status}`);let[,s,a,o]=i.map(Number),c=o,u=Buffer.from(n.data);if(!Number.isSafeInteger(c)||c<=0||s!==e||a!==Math.min(r,c-1)||u.length!==a-e+1)throw new Error("\u7EA2\u679C CDN Range \u6570\u636E\u4E0D\u5B8C\u6574");return{data:u,total:c}}function Xes(t,e){let r=Cb(t,"moov");if(!r)throw new Error("\u7EA2\u679C MP4 \u7F3A\u5C11 moov");let n=t.subarray(r.bodyStart,r.offset+r.size),i=[];for(let o=0;o<n.length;){let c=Cb(n,"trak",o);if(!c)break;let u=n.subarray(c.offset,c.offset+c.size),l=Lts(u,rzr(u,0));if(l)i.push(l);else if(e&&(Cb(u,"encv")||Cb(u,"enca")))throw new Error("\u7EA2\u679C MP4 \u7F3A\u5C11\u52A0\u5BC6\u6837\u672C\u7D22\u5F15");o=c.offset+c.size}let s=e?Uts(t,i):[];if(e&&!s.length)throw new Error("\u7EA2\u679C MP4 \u7F3A\u5C11\u52A0\u5BC6\u6837\u672C\u7D22\u5F15");let a=Buffer.from(t.subarray(0,r.offset+r.size));for(let o of["encv","enca"])for(let c=0;c<a.length;){let u=Cb(a,o,c);if(!u)break;let l=Cz(a.subarray(u.offset,u.offset+u.size),"frma");if(!l||l.length!==4)throw new Error("\u7EA2\u679C MP4 \u7F3A\u5C11\u539F\u59CB\u7F16\u7801\u683C\u5F0F");l.copy(a,u.offset+4),c=u.offset+u.size}return $ts(a),{header:a,samples:s}}async function Zes(t){return t.preparing||(t.preparing=(async()=>{let e=await Tmt(t,0,262143),r=e.data;if(r.length<16||r.toString("ascii",4,8)!=="ftyp")throw new Error("\u7EA2\u679C\u5A92\u4F53\u4E0D\u662F MP4");let n=r.readUInt32BE(0);if(n<8||n+8>r.length||r.toString("ascii",n+4,n+8)!=="moov")throw new Error("\u7EA2\u679C MP4 \u5934\u90E8\u683C\u5F0F\u4E0D\u652F\u6301");let i=n+r.readUInt32BE(n);if(i<=n+8||i>e.total||i>8*uS)throw new Error("\u7EA2\u679C MP4 \u7D22\u5F15\u8FC7\u5927\u6216\u4E0D\u5B8C\u6574");i>r.length&&(r=Buffer.concat([r,(await Tmt(t,r.length,i-1)).data])),r=r.subarray(0,i);let s=t.key?Xes(r,t.key):{header:r,samples:[]};return{total:e.total,...s}})().catch(e=>{throw delete t.preparing,e})),t.preparing}function ets(t,e){if(!t)return null;let r=Pi(t).match(/^bytes=(\d*)-(\d*)$/i);if(!r||!r[1]&&!r[2])return"invalid";let n=r[1]?Number(r[1]):Math.max(0,e-Number(r[2])),i=r[1]&&r[2]?Math.min(Number(r[2]),e-1):e-1;return!Number.isSafeInteger(n)||!Number.isSafeInteger(i)||n<0||n>=e||n>i?"invalid":[n,i]}async function OGr(t,e,r,n,i){return fS(qes,`${t}|${e}|${i}`,async()=>{let s=i*uS,a=Math.min(s+uS,n.total),o=[],c=s;if(c<n.header.length&&(c=Math.min(a,n.header.length),o.push(n.header.subarray(s,c))),c<a){let u=await Tmt(r,c,a-1);o.push(qts(u.data,c,r.key,n))}return Buffer.concat(o)})}async function BGr(t,e){let{vid:r,quality:n}=t.params;if(!/^\d+$/.test(r)||!/^video_\d+$/.test(n))return e.code(400).send("\u65E0\u6548\u7684\u7EA2\u679C\u64AD\u653E\u53C2\u6570");let i=await Wes(r,n,t.server),s=await Zes(i),a=ets(t.headers.range,s.total);if(a==="invalid")return e.code(416).header("Content-Range",`bytes */${s.total}`).send();let[o,c]=a||[0,s.total-1];if(e.code(a?206:200).type("video/mp4").header("Accept-Ranges","bytes").header("Cache-Control","no-store").header("Content-Length",String(c-o+1)),a&&e.header("Content-Range",`bytes ${o}-${c}/${s.total}`),t.method==="HEAD")return e.send();let u=Math.floor(o/uS),l=await OGr(r,n,i,s,u);async function*x(){for(let d=u;d*uS<=c;d+=1){let f=d===u?l:await OGr(r,n,i,s,d);yield f.subarray(Math.max(0,o-d*uS),Math.min(f.length,c-d*uS+1))}}return e.send(UGr.Readable.from(x()))}var GGr="https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_model/v1/",zGr="https://api5-normal-sinfonlinea.fqnovel.com/novel/player/video_detail/v1/",tts="com.phoenix.read/71332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)",rts="com.phoenix.read/74332 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:8d40f833 2026-03-03 QuicVersion:21ac1950 2025-11-18)",Fs={iid:"",device_id:"",ac:"wifi",channel:"update_64",aid:"8662",app_name:"novelread",version_code:"71332",version_name:"7.1.3.32",device_platform:"android",os:"android",ssmix:"a",device_type:"25053RT47C",device_brand:"Redmi",language:"zh",os_api:"36",os_version:"16",manifest_version_code:"71332",resolution:"1280*2772",dpi:"520",update_version_code:"71332",host_abi:"arm64-v8a",dragon_device_type:"phone",pv_player:"71332",compliance_status:"0",need_personal_recommend:"1",player_so_load:"1",is_android_pad_screen:"0"},Sz,MGr=!1,Cmt,Rz=t=>typeof t=="string"&&/^[1-9]\d{9,19}$/.test(t);function nts(t){let e=Es.default.randomBytes(32),r=(0,Omt.gzipSync)(Buffer.from(t)),n=Buffer.from("4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58","hex"),i=o=>Es.default.createHash("sha512").update(o).digest(),s=i(Buffer.concat([i(e),n])),a=Es.default.createCipheriv("aes-128-cbc",s.subarray(0,16),s.subarray(16,32));return Buffer.concat([Buffer.from("746305100000","hex"),e,a.update(Buffer.concat([i(r),r])),a.final()])}async function its(){let t=Date.now(),e=Es.default.randomUUID(),r=Es.default.randomBytes(8).toString("hex"),n={aid:Number(Fs.aid),app_name:Fs.app_name,package:"com.phoenix.read",display_name:"\u7EA2\u679C\u77ED\u5267",app_version:Fs.version_name,version_code:Number(Fs.version_code),update_version_code:Number(Fs.update_version_code),manifest_version_code:Number(Fs.manifest_version_code),channel:Fs.channel,os:"Android",os_version:Fs.os_version,os_api:Number(Fs.os_api),device_model:Fs.device_type,device_brand:Fs.device_brand,device_manufacturer:"Xiaomi",resolution:Fs.resolution,density_dpi:Number(Fs.dpi),language:Fs.language,access:Fs.ac,sdk_version:"3.9.0",sdk_target_version:29,timezone:8,tz_name:"Asia/Shanghai",tz_offset:28800,region:"CN",cdid:e,openudid:r,clientudid:Es.default.randomUUID(),req_id:Es.default.randomUUID()},i=nts(JSON.stringify({magic_tag:"ss_app_log",header:n,_gen_time:t})),s=Math.floor(t/1e3),a=Lmt({...Fs,iid:"",device_id:"",cdid:e,openudid:r,ts:s,_rticket:t}),o=await Dz(`https://log.snssdk.com/service/2/device_register/?${a}`,{method:"POST",data:i,timeout:1e4,headers:{"Content-Type":"application/octet-stream;tt-data=a","x-ss-stub":QGr(i),"x-khronos":String(s),"x-ss-req-ticket":String(t),"x-gorgon":Umt(a,i,s,Es.default.randomInt(65536))}}),c=Fm(Pi(o.data).replace(/("(?:device_id|install_id)"\s*:\s*)(\d+)(?=\s*[,}])/g,'$1"$2"')),u=c?.device_id_str||c?.device_id,l=c?.install_id_str||c?.install_id;if(o.status!==200||!Rz(u)||!Rz(l))throw new Error(`\u7EA2\u679C\u8BBE\u5907\u521D\u59CB\u5316\u5931\u8D25\uFF1AHTTP ${o.status}\uFF0C\u672A\u8FD4\u56DE\u6709\u6548\u8BBE\u5907\u53F7`);return{device_id:u,iid:l}}async function P_e(t,e=""){if(Sz)return Sz;if(!(Rz(Fs.device_id)&&Fs.device_id!==e)){Sz=(async()=>{let r=`${t.prefix}/device`;if(!MGr){let i=await t.db?.getObjectDefault(r,{});if(MGr=!0,Rz(i?.device_id)&&Rz(i?.iid)){Fs={...Fs,device_id:i.device_id,iid:i.iid};return}}let n=await its();await t.db?.push(r,n),Fs={...Fs,...n}})();try{await Sz}finally{Sz=void 0}}}function Lmt(t){return Object.entries(t).map(([e,r])=>{let n=i=>encodeURIComponent(String(i??"")).replace(/[!'()]/g,s=>`%${s.charCodeAt(0).toString(16).toUpperCase()}`);return`${n(e)}=${n(r)}`}).join("&")}function sts(t,e){let r=String(e).toLowerCase(),n=t&&typeof t=="object"?t:{};for(let i of Object.keys(n))if(String(i).toLowerCase()===r){let s=n[i];return Array.isArray(s)?String(s[0]||""):String(s??"")}return""}function ats(t){let e={},r=Pi(t),n=-1,i=0,s=!1,a=!1;for(let o=0;o<r.length;o+=1){let c=r[o];if(s){a?a=!1:c==="\\"?a=!0:c==='"'&&(s=!1);continue}if(c==='"')s=!0;else if(c==="{"||c==="[")i===0&&(n=o),i+=1;else if((c==="}"||c==="]")&&(i-=1,i===0&&n>=0)){let u=Fm(r.slice(n,o+1));u&&typeof u=="object"&&Object.assign(e,u),n=-1}}return e}function QGr(t){return Es.default.createHash("md5").update(t).digest("hex").toUpperCase()}function O_e(t){let e=Buffer.alloc(4);return e.writeUInt32BE(Number(t)>>>0),e}function ots(t){let e=0;for(let r=0;r<8;r+=1)e=e<<1|t>>r&1;return e}function cts(t,e){let r=Array.from({length:256},(s,a)=>a),n=0;for(let s=0;s<256;s+=1)n=n+r[s]+e[s%e.length]&255,[r[s],r[n]]=[r[n],r[s]];let i=0;return n=0,Buffer.from(t.map(s=>(i=i+1&255,n=n+r[i]&255,[r[i],r[n]]=[r[n],r[i]],s^r[r[i]+r[n]&255])))}function Umt(t,e,r,n){let i=Buffer.alloc(4);i.writeUInt32LE(67503104);let s=Buffer.concat([Es.default.createHash("md5").update(t).digest().subarray(0,4),e?Es.default.createHash("md5").update(e).digest().subarray(0,4):Buffer.alloc(4),Buffer.alloc(4),i,O_e(r)]),a=[74,64,22,n>>8&255,71,108,1,n&255],o=cts([...s],a);for(let c=0;c<o.length;c+=1){let u=o[c];u=(u>>4|u<<4)&255;let l=c+1<o.length?o[c+1]:o[0];o[c]=~(ots((l^u)&255)^20)&255}return Buffer.concat([Buffer.from("8404","hex"),Buffer.from([n&255,n>>8&255,64,1]),o]).toString("hex")}function aP(t){return Es.default.createHash("sm3").update(t).digest()}function Ai(t){return Number(t)>>>0}function $m(t,e){let r=e&31,n=Ai(t);return Ai(n<<r|n>>>32-r)}function Na(t,e){let r=e&31,n=Ai(t);return Ai(n>>>r|n<<32-r)}function R_e(t,e){let r=BigInt(e)&63n,n=BigInt.asUintN(64,BigInt(t));return BigInt.asUintN(64,n>>r|n<<64n-r)}function Mc(t){let e=Buffer.alloc(4);return e.writeUInt32LE(Ai(t)),e}function uts(t){let e=BigInt(t);return e<0n?-e*2n-1n:e*2n}function wz(t){let e=BigInt(t),r=[];for(;e>127n;)r.push(Number(e&127n|128n)),e>>=7n;return r.push(Number(e)),Buffer.from(r)}function lts(t,e,r="string"){if(e==null||e==="")return Buffer.alloc(0);if(r==="bytes"||r==="string"||r==="message"){let n=r==="bytes"?Buffer.from(e):r==="message"?e:Buffer.from(String(e));return Buffer.concat([wz(BigInt(t)<<3n|2n),wz(n.length),n])}if(r==="float"){let n=Buffer.alloc(4);return n.writeFloatLE(Number(e)),Buffer.concat([wz(BigInt(t)<<3n|5n),n])}return Buffer.concat([wz(BigInt(t)<<3n),wz(r==="sint"?uts(e):e)])}function xS(t){return Buffer.concat(t.map(([e,r,n])=>lts(e,r,n)))}function dS(t,e){let r=Ai(t);for(let n=0;n<e.length;n+=1)(n&1)===0?r=Ai(r>>>4^r^r<<6^e[n]):r=Ai(~(r>>>7^r^(e[n]|r<<12)));return r}function Rmt(t){let e=539100192;for(let r=0;r<12;r+=1){let n=(r&1)===0?e>>>3^e:e>>>5^e;e=(r&1)===0?t[r]^e<<7:t[r]|e<<11,(r&1)!==0&&(e=~e),e=Ai(e^n)}return Ai((e|4)^16777216)}var xts=[2813263392,1900671446,1206176263,3920990055,2478384350,3323252981,951050479,2998644083,3796124867,2637884571,3749394404,3635506496,4172034488,1991878923,836252654,2503986788,892704164,1175044411,915558408,2355956005,1576386935,486274347,2320476144,290235230,2173958532,2054850355,829076693,1008783305,2799191123,974671884,2039399546,2544331560,1724186518,1366385731,231930939,3043585447,3152755397,1548997124,3542485198,1920580076,4095250127,4158100443,858571921,2876681749,2615928615,413143940,1542060199,1603315540,968254400,912735363,2090005780,2642253015,3806910890,1602133673,2059224401,1453196762,1084380722,1039509925,3132325248,1161987804,1063079544,64468829,2986232567,2779457187],dts=Buffer.from("0f0704000908030a060b050d0e010c020f05080c0009020103070e060b0a0d04060500070c000a04080f010b0d09020e060b02050403080101070a000d0c090e0d070e0f0b0208030c0509010004060a0d0902060f0b0a040807000c0503010e0c090f07060f030e020d0405010b0a000c050a090e0802040407030f01060b000b0f0408020a0700090d06010e03050c0b060a0508020c03070f0e090d0001040906080f050800040a0b030d01020c0e090d0c0604070a03030f00080105020e01000d0f090a0b0e0402080703060c0501080a0c0f0905060b000304020e070d04080f000c0f0e0d0a01060207090503040205080d0b0a0606000e0f070c09030a08040f000b01060d0c0709030e05020a070b050f00020e0108030d0c0609040d070f08050f06040b0a0e0c090002030d0c020704010b0e0e08060f09050003","hex");function N_e(t,e,r,n,i,s,a,o){let c;return t===0?c=r&n|~r&i:t===1?c=r&i|n&~i:t===2?c=r^n^i:c=n^(r|~i),Ai(r+$m(Ai(e+c+s+o),a))}function fts(t,e,r,n){let i=xts.map(h=>Na(h,n)),s=[Na(2044785403,e),Na(3367314800,e),Na(3955423437,e),Na(2081443219,e)],a=e+6&255,o=[Na(431900774,a),Na(3898181300,a),Na(3785044590,a),Na(1909577684,a)],c=[];for(let h=0;h<16;h+=1)c.push(t.readUInt32LE(h*4));let[u,l,x,d]=s,f=(h,m,g)=>{for(let b=0;b<16;b+=1){let y=b&3,A=y===0?N_e(h,u,l,x,d,c[r[g+b]],m[b],i[g+b]):y===1?N_e(h,d,u,l,x,c[r[g+b]],m[b],i[g+b]):y===2?N_e(h,x,d,u,l,c[r[g+b]],m[b],i[g+b]):N_e(h,l,x,d,u,c[r[g+b]],m[b],i[g+b]);y===0?u=A:y===1?d=A:y===2?x=A:l=A}};f(0,[7,12,17,22,7,12,17,22,7,12,17,22,7,12,17,22],0),f(1,[5,9,14,20,5,9,14,20,5,9,14,20,5,9,14,20],16),f(2,[4,11,16,23,4,11,16,23,4,11,16,23,4,11,16,23],32),f(3,[6,10,15,21,6,10,15,21,6,10,15,21,6,10,15,21],48);let p=Buffer.alloc(16);return p.writeUInt32LE(Ai(s[0]+u^o[0]),0),p.writeUInt32LE(Ai(s[1]+l^o[1]),4),p.writeUInt32LE(Ai(s[2]+x^o[2]),8),p.writeUInt32LE(Ai(s[3]+d^o[3]),12),Buffer.concat([p,Mc(Rmt(p))])}function pts(t,e,r,n,i){let s=(t&13)*86,a=(s>>>15&255)+(s>>>8&255),o=[2306929307,3948190847,2961647323,3557602790,3908393444][a],c=o+i+1&255,u=Ai(o+i),l=u+5&7,x=[132,150,119,157,212,21,11,248],d=Buffer.from(x.map(p=>(p|p<<8)>>l&255)),f=Buffer.concat([e,r,n,d,Buffer.from("a0010000","hex")]);return fts(f,u,dts.subarray(a<<6,a+1<<6),c)}function hts(t,e){let r=Buffer.alloc(Math.min(t.length,e.length));for(let n=0;n<r.length;n+=1)r[n]=t[n]^e[n];return r}var mts=[2059030472,1729520903,1677982208,873419055,984304912,3005047866,2874125293,2152413264],YGr=[3954593711,128638146,3476129727,3759225087,1829502207,1513137086,3021657656,873991864,4063488879,2980414668,3435335111,1204935505,3579204574,1890078625,1464286226,4151247496,738688778,3658336976,4223168364,4257533696,1753874957,3866543782,2362848139,440175886,3437801579,1792077067,2689738519,3698437251,579197809,3585400230,1936688720,1700802668,1635574438,3827515774,172024131,1414414386,2296380202,1902910176,1279687304,95566771,3788552294,3131301048,2922607827,3275233872,386070363,4268598120,4038381384,1309670328,1923797261,650459709,4072464630,3025499521,1243971549,2352054946,2869640070,1029569300,1326462516,3548074711,1146027798,3943314385,1822977902,2640807,137919738,1605596550];function gts(t,e,r,n){let i=dS(dS(dS(539167016,t),e),r),s=i&15,a=s*171>>9,o=s-a*3;if(o===2)return pts(i,t,e,r,n);if(o!==0)return Buffer.concat([t.subarray(0,16),e,Mc(Rmt(Buffer.concat([t,e])))]);let u=[3299313024,3015769401,3314308742,3383376807,4121406962,2520526545][a],l=u+n+1&255,x=Ai(u+n),d=YGr.map(C=>Na(C,l)),f=x+2&7,p=[250,69,97,215],h=Buffer.from(p.map(C=>(C|C<<8)>>f&255)),m=Buffer.concat([t,e,r,h,Buffer.from("00000000000001a0","hex")]),g=[];for(let C=0;C<m.length;C+=4)g.push(m.readUInt32BE(C));let b=g[0];for(let C=0;C<112;C+=1){let T=g[C+1],P=g[C+14],N=$m(T,14)^$m(T,25)^T>>>3,O=$m(P,13)^$m(P,15)^P>>>10;g.push(Ai(b+g[C+9]+N+O)),b=T}let y=[2059030472,1729520903,1677982208,873419055,984304912,3005047866,2874125293,2152413264].map(C=>Na(C,x&31)),A=[[101,5,7,6,3,2,1,0,5,4,3],[96,0,6,7,5,3,2,1,5,4,4],[96,7,6,2,1,4,0,5,4,3,5],[99,3,6,2,4,5,1,0,0,7,6],[96,0,5,6,7,3,1,2,5,4,4],[100,2,0,3,5,4,6,7,2,1,5]][a],E=y.slice();for(let C=0;C<A[0];C+=1){let T=u+C,P=g[T&127],N=(E[A[3]]^E[A[4]])&E[A[1]]^E[A[3]],O=$m(E[A[1]],26)^$m(E[A[1]],21)^$m(E[A[1]],7),k=Ai(P+N+O+d[T&63]+E[A[5]]),B=$m(E[A[2]],30)^$m(E[A[2]],19)^$m(E[A[2]],10),V=E[A[2]]&E[A[6]]|(E[A[2]]|E[A[6]])&E[A[7]],q=Ai(B+V),z=E[A[9]];E.unshift(E.pop()),E[A[10]]=Ai(q+k),E[A[8]]=Ai(z+k)}let I=Buffer.alloc(32);for(let C=0;C<8;C+=1)I.writeUInt32BE(Ai(E[C]+y[C]),C*4);return hts(I.subarray(0,16),I.subarray(16)).copy(I,0),Buffer.concat([I.subarray(0,16),Mc(Rmt(I.subarray(0,16)))])}function yts(t,e){return xS([[1,1,"sint"],[2,2,"sint"],[3,"8662"],[4,t],[5,"Ai6svO3PyrwDOUSmO6ZcResxu"],[6,"!noperm!"],[7,-888888,"sint"],[8,-888888,"sint"],[9,3,"sint"],[10,-888888,"sint"],[11,"!notset!"],[12,"Asia/Shanghai,8"],[13,"zh_CN"],[14,4,"sint"],[16,255.24993896484375,"float"],[17,35.58599090576172,"float"],[18,3.467449188232422,"float"],[19,3.467449188232422,"float"],[20,255.1754913330078,"float"],[21,42.17544174194336,"float"],[22,"16"],[23,41,"sint"],[24,36,"sint"],[25,1728388016635,"sint"],[26,1728388016635,"sint"],[27,1728388016635,"sint"],[28,1728388016637,"sint"],[29,-1,"sint"],[30,"25053RT47C"],[31,"Redmi"],[32,"25053RT47C"],[33,"25053RT47C"],[34,"Xiaomi"],[35,"Redmi"],[36,"Redmi"],[38,31,"sint"]])}var bts=Buffer.from("+n0Ia5xZs0sEXznQOEqRmQBnpiCf9U2Ccybu3xhmgzOAAxn72f6uqqmwUsYL83klTni0NqxdGieeiNu9PGPsSRXBMB/cuFbUbM3KCUPINaPvHvSW0vwOcnuUhNHqRVpiAj/TEoE0K91+5ijypUYTATsh9mE3KSoN7Yyvv51cuyR2D3XkU4nhmI2xmmVwT1RMWKtub4sjxAcRDLrPoKSO2AU9FLLadMPX577Wf95IFj6FkKFVt3dCIsmGUC4X+WQxLJvxbRxEaOPpqJOXyzJX6+Vxaq3AzMfF/WAdoi1Hp+JRaV56zgpBtpWP97mH4DoGEIq1+FvV8LyS/3wvwugbQOwb2r26mJEMsiuDQTRn+wrYdrVGBVlhI3WQhyrjUBVMrLF5667llUcEaPCGPVGLD8qO5LlO8hKCvA7V9+8oJc9bXelqVQLhM76T5/WtnT45JKji+hdX0HoNCDDWuKON/QeaxB5uImSX0h2wv0VmP2zd2yeApxHcpsVS+MC2yFwAc2B7oBkTqsk1SEvTpM2fmfMQREBUfin0Bh+iq6EvPPavhWI2IX9e3yAas7Tm/3KEj2UmlFp36kN4x0rMLBRrxuh0U/zUHM4xcAMYjJY4MonxOl/X+alpt2M3WMI7w3HLnpIBigtNiJu7T21v4P6lSd5WFgntnMEt7oF92XzRLkJbTcGmXepE/UVOG6E/0YnhfS+q26utWcuxzpooyeD2cDlK1/8w9d28VzsRjbLuALbmGlp8+d7EzS6Au7lMpZ+ECMZvQmzwJ+eLOpxR+2chdUExp8ogQyq3v9l68rX4jCwjg0+PYKAEEzcU4wHFY2ZcdIHfWL1okD3SszT0GZMyKdZJrg1L2AeerB4tC0C4crp2EHGo5FYdSP7lwkeR2ocmnR+Ia8CYviUJlzOjhRZef9xuVOn3qcjow3fQgivsAmKKkg4+sA8F8/GWeDiGNhg8JM8KtFPMYWWkx5TVFX5t73kiNRJqjlIGVXtGZFCV4gzt0xcDopuZ6xz8r9Rzafpf9ywev8jh8592gHFIqpStZPuJxmDDMrNN0uBE3V+oscdoIzTJbRJ/t+sVvqnReJOgDJKk10fjisJwqyZBmnmn2BSFj8BvVtCMEbkuPOKdzw7eA11GPs04Qw8zWtkaZWwiO/wwpojqN6K0jY5RnNZA7vn4hPSul+nKCkVnVwQvg1zVxcSCtqORmB9KrJaBbssbCQivGJVJfVTt+hYxOtq4ZvWl8f4QAQZ0zGPffCgl9s6yT4vlvIdpu4YhBwA25wtQWZsc6GJYGWHyvSdeuh3mmUI9DSq13Fsp8C1MU3tqc04/df9LoTUXVXI5INOw/e8C7Hd+5CvbkMEFnnrUUmskEw==","base64");function k_e(t,e){let r=Buffer.from(t);for(let n=0;n<r.length;n+=1)r[n]^=e[n%e.length];return r}function KGr(t){return Array.from({length:4},(e,r)=>Array.from(t.subarray(r*4,r*4+4)))}function Nmt(t){return Buffer.from(t.flat())}function WGr(t){for(let e=0;e<4;e+=1){let r=t[0][e]^t[1][e]^t[2][e]^t[3][e],n=t[0][e],i=s=>(s<<1^(s&128?27:0))&255;t[0][e]^=r^i(t[0][e]^t[1][e]),t[1][e]^=r^i(t[1][e]^t[2][e]),t[2][e]^=r^i(t[2][e]^t[3][e]),t[3][e]^=r^i(t[3][e]^n)}}var Dmt=class{constructor(e,r){this.wordSize=r&3,this.box=bts.subarray(this.wordSize*256,(this.wordSize+1)*256),this.con2=[[1,0,2,3],[2,0,3,1],[0,1,3,2],[1,0,2,3]][this.wordSize],this.order=[[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3],[0,9,14,15,4,13,2,7,8,1,6,3,12,5,10,11],[0,9,14,7,4,13,2,11,8,1,6,3,12,5,10,15],[0,9,14,11,4,13,2,7,8,1,6,15,12,5,10,3]][this.wordSize];let n=[3389152732,2185086278,3376547203,3264750175][this.wordSize],i=Buffer.alloc(16);for(let c=0;c<4;c+=1)i.writeUInt32LE(n,c*4);let s=k_e(i,e),a=Buffer.concat([s,Buffer.alloc(32)]),o=8;for(let c=4;c<12;c+=1){let u=4*(c-1),l=a[u],x=a[u+1],d=a[u+2],f=a[u+3];if((c&3)===0){let p=(Ai(n>>(o&24))^this.box[x])&255;x=this.box[d],d=this.box[f],f=this.box[l],l=p}o+=2,a[u+4]=l^a[u-12],a[u+5]=x^a[u-11],a[u+6]=d^a[u-10],a[u+7]=f^a[u-9]}this.keys=Array.from({length:12},(c,u)=>Array.from(a.subarray(u*4,u*4+4)))}add(e,r){for(let n=0;n<4;n+=1)for(let i=0;i<4;i+=1)e[n][i]^=r[n][i]}addCon(e,r){for(let n=0;n<4;n+=1)for(let i=0;i<4;i+=1)e[n][i]^=r[n][this.con2[i]]}sub(e){for(let n=0;n<4;n+=1)for(let i=0;i<4;i+=1)e[n][i]=this.box[e[n][i]];let r=e.map(n=>n.slice());for(let n=0;n<4;n+=1)e[n]=r[this.con2[n]]}shift(e){let r=Nmt(e);for(let n=0;n<16;n+=1)e[Math.floor(n/4)][n%4]=r[this.order[n]]}shiftCon(e){let r=e.map(n=>n.slice());for(let n=0;n<4;n+=1)e[n]=this.con2.map(i=>r[n][i])}block(e){let r=KGr(e);this.addCon(r,this.keys.slice(0,4));for(let n=1;n<3;n+=1)this.sub(r),this.shift(r),n===1&&(this.shiftCon(r),WGr(r)),this.addCon(r,this.keys.slice(n*4));return this.add(r,this.keys.slice(4)),Nmt(r)}encrypt(e,r){let n=Buffer.from(e),i=Buffer.alloc(32);for(let u=0;u<31;u+=1){let l=u*8,g=n[l]>>4&2|n[l+1]&64|n[l+2]>>2&1|n[l+3]<<3&128|n[l+4]>>1&4|n[l+5]<<3&16|n[l+6]<<5&32;i[u]=g|n[l+7]>>4&8}i[31]=1;let s=[],a=Buffer.from(r);for(let u=0;u<i.length;u+=16){let l=this.block(k_e(i.subarray(u,u+16),a));s.push(l),a=l}let o=Buffer.concat(s),c=Buffer.from(n);for(let u=0;u<31;u+=1){let l=u*8,x=o[u];c[l]&=223,c[l]|=x<<4&32,c[l+1]&=191,c[l+1]|=x&64,c[l+2]&=251,c[l+2]|=x<<2&4,c[l+3]&=239,c[l+3]|=x>>3&16,c[l+4]&=247,c[l+4]|=x+x&8,c[l+5]&=253,c[l+5]|=x>>3&2,c[l+6]&=254,c[l+6]|=x>>5&1,c[l+7]&=127,c[l+7]|=x<<4&128}return Buffer.concat([o.subarray(-1),c])}};function JGr(t,e){let r=Buffer.alloc(t.length);for(let a=0;a<t.length;a+=1){let o=a*4&28,c=e[o],u=e[o+1],l=((t[a]<<4|t[a]>>>4)&255)+c;l=~l^u,l=((l&255)<<3|(l&255)>>>5)&255,l=l+u&255,l=(l^c)&255,r[t.length-a-1]=~l&255}let n=r[r.length-1]^r[r.length-2],i=r[0];r[0]=~n+i&255,r[1]=(r[0]^r[r.length-1]^254)+r[1]&255,r[2]=r[2]+(n-i^(r[1]<<3|r[1]>>>5)&255^2)&255;for(let a=0;a<r.length-4;a+=1){let o=(r[a+2]<<3|r[a+2]>>>5)&255^r[a+1]^a+3;r[a+3]=~o+r[a+3]&255}r[r.length-1]^=r[r.length-2];let s=0;for(let a=0;a<r.length-1;a+=1)s+=r[a+1];return r[0]=(r[0]^r[1])+s&255,r}function Ats(t,e){let r=Buffer.concat([t,Mc(e),t]),n=aP(r),i=e>>16&255,s=(i<<11|e>>>24)^i>>5^i;return s=~s>>>0,[n,Mc(s)]}function Ets(t,e,r,n=Fs){let i=e?Es.default.createHash("md5").update(e).digest():Buffer.alloc(16),s=aP(t.split("?")[1]),a=Mc(r),o=gts(s,i,a,r),c=xS([[1,111,"sint"],[2,10,"sint"],[3,694367,"sint"],[5,586952199,"sint"]]),u=Math.floor(Math.random()*4294967296),l=Math.floor(Math.random()*21)+100,x=Math.floor(Math.random()*2e3)+10001,d=xS([[1,l,"sint"],[2,146331399,"sint"],[3,146331396,"sint"],[5,7,"sint"],[6,"v04.06.04.03-bugfix"],[7,x,"sint"],[12,yts(n.device_id,n.version_name),"message"],[13,xS([[1,Math.floor(Date.now()/1e3),"sint"],[2,-2,"sint"],[4,200,"sint"]]),"message"],[14,n.version_name]]),f=aP(Buffer.concat([Buffer.from(t.split("?")[1]),i,Buffer.from("none")])),p=xS([[1,Buffer.from("f7e85ffad7d7dc3bd62ac87057cf6118","hex"),"bytes"],[2,3,"sint"],[3,u,"sint"],[4,"8662"],[5,n.device_id],[6,"1588093228"],[7,n.version_name],[8,"v04.06.04-ml-android"],[9,67503104,"sint"],[10,Buffer.from("4001000000000000","hex"),"bytes"],[12,r,"sint"],[13,o,"bytes"],[14,s.subarray(0,6),"bytes"],[15,c,"message"],[16,"AXYQOS6n2m60x1fVZHIrH3iol"],[17,r,"sint"],[19,f,"bytes"],[20,"none"],[21,312,"sint"],[23,d,"message"],[24,'{"cmr":16777216,"cmr2":16777216,"un_h":1879194040,"vpn":0,"kd":0,"fkd":3672518972,"pd":-1872573247,"dyn":"","do":0,"tk":true}']]),h=Math.floor(Math.random()*4294967296),[m,g]=Ats(Buffer.from("8ebdfa3806ecc5cee79423e6029ed82540bc2218bb7eae f71cb691f7aa8aa2f5".replace(/ /g,""),"hex"),h),b=JGr(p,m);b=Buffer.concat([Buffer.from("4001000000000000","hex"),b]).reverse();for(let T=0;T<b.length;T+=1)b[T]^=g[~T&3];let y=(s[0]&63)<<14|402653185|(o[0]&63)<<8,A=Math.floor(Math.random()*4294967296),E=Buffer.concat([Buffer.from([53]),Mc(A),Mc(y),b,Buffer.from([h>>16,h>>24])]),I=new Dmt(Buffer.from("f1593376766ea98d34f31b057a9d5be4","hex"),r).encrypt(E,Buffer.from("1fe109a4125283f418de9e051a969e12","hex")),S=Buffer.from("03000000f7e85ffad7d7dc3bd62ac87057cf6118","hex"),C=Buffer.alloc(20);for(let T=0;T<20;T+=4)C.writeUInt32LE(Ai(S.readUInt32LE(T)^r),T);return Buffer.concat([C,Buffer.from([h&255,h>>8&255,0,1]),I]).toString("base64")}function XGr(t,e="1588093228",r=Math.floor(Math.random()*4294967296)){let n=Buffer.concat([Mc(r),Buffer.from("8662")]),i=Es.default.createHash("md5").update(n).digest(),s=Buffer.from(i.toString("hex"),"ascii"),a=[];for(let f=0;f<4;f+=1)a.push(s.readBigUInt64LE(f*8));let o=[a[0]],c=a[0],u=a[1];a.splice(0,2);for(let f=0;f<34;f+=1){let p=BigInt.asUintN(64,R_e(u,8)+c);p=BigInt.asUintN(64,p^BigInt(f)),a.push(p),p=BigInt.asUintN(64,p^R_e(c,61)),o.push(p),c=p,u=a.shift()}let l=Buffer.from(`${t}-${e}-8662`),x=Buffer.alloc(Math.ceil((l.length+1)/16)*16,16-l.length%16);l.copy(x);let d=[];for(let f=0;f<x.length;f+=16){let p=x.readBigUInt64LE(f),h=x.readBigUInt64LE(f+8);for(let g=0;g<34;g+=1)h=BigInt.asUintN(64,o[g]^p+R_e(h,8)),p=BigInt.asUintN(64,h^R_e(p,61));let m=Buffer.alloc(16);m.writeBigUInt64LE(p),m.writeBigUInt64LE(h,8),d.push(m)}return Buffer.concat([Mc(r),...d]).toString("base64")}function ZGr(t,e,r){let n=e?Es.default.createHash("md5").update(e).digest():Buffer.alloc(16),i=aP(t.split("?")[1]),a=dS(dS(dS(539167016,i),n),Mc(r))&15;return a-(a*171>>9)*3}var Nz=Buffer.from("sjwqRwog0QXcP4xEOPgnLtRtbIn/3N7dUQhpjSbpSJ0=","base64"),vts=Buffer.from("UykP6eUfMW+Q90p+A002d4SrSSN80BNc3GMsMi/Tvg4mJKQX7NkVGn/2T2BzCof5RF7GraL4ZdIraWxBiPJMDfN7dVELk59rwv5og+aLyMciGBugvbCMmHG1DJoWtG7qju0gukuKFOD88UaNu+8FqT5anX3PBomGNcH9mfXeKHqAxZTaqrGbYnn711Bwy1LrJVXEVuOeeDmFOHTi8AE6wLZHQtjKEOS3nJVd6LhDzk7UZKanLtUICRyS57Pu3R4d0Sr6wyFhj6PWX5FnyYL0PWalPGoZl1hbNG2/lnL/N828BzstrhFFMwTfAIFUdrKhP8zbMLlXqKyv4SdAAkhZEjiSJWPjZAbTeiQQC3kCoCgETiGEU8KjmRmcnRPcQMVbpn5QInOFDr3BouIYi48tnjy5CbjEaiqfSm3ZMAfq+mW3s6iBqpCMx08K12u7tYYXw3ASygWkaf1E5i7s8eQnLOhgwK5erfmbINjwI0F0AG8/EQ12V9AWRdTv+PcUccv+HLL1Jkhye/PJ3lUVPgMbTWF1fbY9v3eC7q/pAYqIkTYvsUdZrDK6sDs0mutaN3xRVr5MjfvhOmhL2jnPg2aXyJRUX+DySRrOqfxiUvT/Hg/nK9Lfbmen9jXlvMbRpd2VHYmWCIehjrQMeFzbH4DtQimTM6uYzdZ/MWzVQ0ZYXczXWftyJ4mwiAfMD9opP35eGBm7A1NRcCCzHT0AN0lSvqLEIehiBAqeyJKgWyZreg0Mwxb0g7ga85cVZX/+Mq2N4MEwd2RgNSNu5TY+X5AOmnz4UKgc2ZYLbfczFyJvmeqm//Fc7DSsuYJGY5uRirKFFGanzfxK0bUsKulaWNNzTkfd1bdWAZP2RO+cQIt97jm01qq/Tedh4yUtTHujhDGHdF1V5qXbBdQrRcrtQ8DF0LZL+p2UpKnY8vDhoQjc/SiP0rwfx71nVBITgWnLCSSYdbo7aM+xEYCvrhBPyXiVccbfzgJBOIZ5auIePEiMwhufQjoGbC6r+Y4v3utXduT10JpRW6WMu6s+N7Cf1PbZJE34BRLoTNeVa+MBz2TxQp1YV3zCQfOixlUUT4Gq+VpOEI2olLOJcFYa6QAmGfu6yR+pIu0gK/xiywjg3ip/NjFDX4tHyKPFY7TbQHHOdMRtpvppap4oLR6CXWY7k7/VbEjc4YhLsQ/M6gY5KfdGRD/YMKQjLlPaIaHy0b3+vDoCwQobitMdBP1hZZDScqxzfpjrM69gUocWvueOwO6GmQMRdyd9nP8yVCxnyvX0RZFoEzWuDhePNAmngD24OJLd5bm38MdQ4krvB3ut1nigm4ULhOwVl+SWPLXmdd8cDW+2GEluzXbDXHmDJVkML7J6Xg==","base64"),_ts=[3149258354,3563294043,2460350267,2314772937],Its=[[2,0,3,1],[1,3,2,0],[3,2,1,0],[2,3,1,0]],Sts=[[15,7,3,11],[11,3,15,7],[3,15,11,7],[15,3,11,7]],wts=[[5,7],[0,6],[4,2],[2,3],[6,1],[7,0],[3,4],[1,5]],Cts=[[[0,1,3,7,4,5,2,6],7,15,100],[[5,3,6,4,0,2,7,1],2,13,96],[[7,6,5,4,3,1,0,2],3,62,94],[[6,7,4,0,2,5,1,3],4,79,97],[[3,5,2,7,1,0,4,6],7,66,96],[[6,2,7,4,1,3,0,5],6,127,99]];function Tts(t,e,r){let n=Buffer.concat([t,e,Mc(r)]),i=dS(539167016,n)&15;if(i%3!==0)throw new Error("\u7EA2\u679C\u64AD\u653E\u7B7E\u540D\u5206\u652F\u65E0\u6548");let[s,a,o,c]=Cts[i/3],u=r+o+2&7,l=Buffer.from([250,69,97,215].map(b=>(b>>>u|b<<8-u)&255)),x=Buffer.concat([n,l,Buffer.from("00000000000001a0","hex")]),d=Array.from({length:16},(b,y)=>x.readUInt32BE(y*4));for(let b=16;b<128;b+=1){let y=d[b-15],A=d[b-2];d.push(Ai(d[b-16]+(Na(y,7)^Na(y,18)^y>>>3)+d[b-7]+(Na(A,19)^Na(A,17)^A>>>10)))}let f=mts.map(b=>Na(b,r+o)),p=YGr.map(b=>Na(b,r+o+1)),h=f.slice();for(let b=o;b<o+c;b+=1){let[y,A,E,I,S,C,T,P]=s.map(k=>h[k]),N=Ai(P+(Na(S,25)^Na(S,11)^Na(S,6))+(T^S&(C^T))+p[b&63]+d[b&127]),O=[h[7],...h.slice(0,7)];O[s[3]+1&7]=Ai(I+N),O[a]=Ai(N+(Na(y,2)^Na(y,13)^Na(y,22))+((y|A)&E|y&A)),h=O}let m=Buffer.alloc(32);h.forEach((b,y)=>m.writeUInt32BE(Ai(b+f[y]),y*4));let g=k_e(m.subarray(0,16),m.subarray(16));return Buffer.concat([g,Mc(Pmt(g.subarray(0,8),539100192)&-37^16777216)])}function Pmt(t,e=0){let r=Ai(e);for(let n=0;n<t.length;n+=1)r=n%2===0?Ai(r>>>3^t[n]^r<<7^r):Ai(~(r^(t[n]|r<<11)^r>>>5));return r}var kmt=class{constructor(e){this.mode=e&3,this.box=vts.subarray(this.mode*256,(this.mode+1)*256),this.order=Its[this.mode];let r=_ts[this.mode],n=Es.default.createHash("md5").update(Nz.subarray(0,16)).digest();this.iv=Es.default.createHash("md5").update(Nz.subarray(16)).digest(),this.keys=Buffer.alloc(48);for(let a=0;a<16;a+=1)this.keys[a]=n[a]^r>>>a%4*8&255;for(let a=4;a<12;a+=1){let o=[...this.keys.subarray((a-1)*4,a*4)];a%4===0&&(o=[o[1],o[2],o[3],o[0]].map(c=>this.box[c]),o[0]^=r>>>(a<<1&24)&(this.mode===3?249:255));for(let c=0;c<4;c+=1)this.keys[a*4+c]=o[c]^this.keys[(a-4)*4+c]}let i=Array.from({length:16},(a,o)=>o%4+this.order[Math.floor(o/4)]*4);this.shift=i.slice();let s=[1,9,5,13,9,1,13,5,2,14,6,2,10,6,14,10];for(let a=0;a<s.length;a+=2)this.shift[s[a]]=i[s[a+1]];[3,7,11,15].forEach((a,o)=>{this.shift[a]=i[Sts[this.mode][o]]})}add(e,r){for(let n=0;n<16;n+=1)e[n]^=this.keys[r+Math.floor(n/4)*4+this.order[n%4]]}substitute(e){return Buffer.from(this.shift.map(r=>this.box[e[r]]))}block(e){this.add(e,0),e=this.substitute(e);let r=KGr(Buffer.from(Array.from({length:16},(n,i)=>e[Math.floor(i/4)*4+this.order[i%4]])));WGr(r),e=Nmt(r),this.add(e,16),e=this.substitute(e),this.add(e,32);for(let n=0;n<16;n+=1)e[n]^=this.keys[n+16];return e}encrypt(e){let r=[];for(let o=0;o<8&&r.length<31;o+=1)for(let c=0;c<Math.floor(e.length/8)&&r.length<31;c+=1)r.push(wts.map(([u,l])=>[c*8+u,l+o&7]));if(r.length!==31)throw new Error("\u7EA2\u679C\u64AD\u653E\u7B7E\u540D\u5E27\u8FC7\u77ED");let n=Buffer.alloc(32);for(let o=0;o<31;o+=1)r[o].forEach(([c,u],l)=>{n[o]|=(e[c]>>>u&1)<<l});n[31]=1;let i=Buffer.alloc(32),s=this.iv;for(let o=0;o<32;o+=16)s=this.block(k_e(n.subarray(o,o+16),s)),s.copy(i,o);let a=Buffer.from(e);for(let o=0;o<31;o+=1)r[o].forEach(([c,u],l)=>{a[c]=a[c]&~(1<<u)|(i[o]>>>l&1)<<u});return Buffer.concat([i.subarray(31),a])}};function Rts(t,e,r,n,i=Buffer.alloc(8)){if(t.length<13||i.length!==8)throw new Error("\u7EA2\u679C\u64AD\u653E\u7B7E\u540D\u6570\u636E\u4E0D\u5B8C\u6574");let s=Mc(r),a=aP(Buffer.concat([Nz,s,Nz])),o=JGr(t,a),c=O_e(Pmt(s.subarray(2))),u=Buffer.from(Buffer.concat([i,o]).reverse());for(let f=0;f<u.length;f+=1)u[f]^=c[f%4];let l=Buffer.alloc(8);l.writeBigUInt64LE(BigInt.asUintN(64,n));let x=Buffer.concat([Buffer.from([Pmt(Nz)&255]),l,u,s.subarray(2)]),d=Buffer.concat([5,3394194221,1124955465,749647167,1456237858].map(f=>Mc(f^e)));return Buffer.concat([d,s.subarray(0,2),Buffer.from([0,1]),new kmt(e).encrypt(x)]).toString("base64")}function Nts(t,e,r,n,i=Es.default.randomBytes(12),s={}){if(!Buffer.isBuffer(i)||i.length!==12)throw new Error("\u7EA2\u679C\u64AD\u653E\u7B7E\u540D\u968F\u673A\u8F93\u5165\u65E0\u6548");let a={counter:1,...s},o=aP(t),c=e?.length?Es.default.createHash("md5").update(e).digest():Buffer.alloc(16),u=Tts(o,c,r),l=Array.from({length:3},(p,h)=>i.readUInt32LE(h*4)&2147483647),x=Buffer.alloc(8),d=xS([[1,Buffer.from("2d4b4fca49750d433fb5ae2c226dcc56","hex"),"bytes"],[2,5,"sint"],[3,l[0],"sint"],[4,"8662"],[5,n.device_id],[6,"646637794"],[8,"v04.10.03-ml-android"],[9,67764992,"sint"],[10,x,"bytes"],[12,r,"sint"],[13,u,"bytes"],[14,o.subarray(0,6),"bytes"],[15,xS([[1,a.counter|0,"sint"],[2,694367,"sint"],[3,694367,"sint"],[5,694367,"sint"]]),"message"],[17,r,"sint"]]),f=0x1800000100000000n|BigInt(o[0]&63)<<46n|BigInt(u[0]&63)<<40n|BigInt(l[2]);return{"x-medusa":Rts(d,r,l[1],f,x),"x-argus":Mc(r).toString("base64"),"x-ladon":O_e(r).toString("base64")}}function Dts(t,e=GGr,r={}){let n={...Fs,channel:"update_64",version_code:"74332",version_name:"7.4.3.32",manifest_version_code:"74332",update_version_code:"74332",pv_player:"74332"},i=Date.now(),s=Math.floor(i/1e3);Cmt?.deviceId!==n.device_id&&(Cmt={deviceId:n.device_id,counter:0});let a=Es.default.randomBytes(16).toString("hex");for(let o=0;o<128;o+=1){let c=i+o,u=Lmt({...n,...r,ts:String(s),_rticket:String(c)}),l=`${e}?${u}`;if(ZGr(l,t,s)===0)return{url:l,deviceId:n.device_id,headers:{"User-Agent":rts,"Content-Encoding":"gzip","Content-Type":"application/json; charset=UTF-8",Accept:"application/json; charset=utf-8,application/x-protobuf","x-khronos":String(s),"x-ss-req-ticket":String(c),"x-ss-stub":QGr(t),"x-gorgon":Umt(u,t,s,Es.default.randomInt(65536)),"x-helios":XGr(s,"646637794"),...Nts(u,t,s,n,void 0,{counter:++Cmt.counter}),"x-xs-from-web":"0","sdk-version":"2",lc:"101","x-ss-dp":"8662","passport-sdk-version":"5051452","x-vc-bdturing-sdk-version":"4.0.3.cn","X-Tt-Store-Region":"cn","X-Tt-Store-Region-Src":"did","x-reading-request":`${c}-${Es.default.randomInt(2e9)}`,"x-tt-trace-id":`00-${a}-${a.slice(0,16)}-01`}}}throw new Error("\u7EA2\u679C\u64AD\u653E\u7B7E\u540D\u751F\u6210\u5931\u8D25")}async function Pts(t,e){return ezr(GGr,{},{video_id:Pi(t),content_type:1004,biz_param:{detail_page_version:0,device_level:4,disable_digg_stat:!1,disable_video_relate_book:!1,from_video_id:"",need_all_video_definition:!0,need_mp4_align:!1,use_os_player:!1,use_server_dns:!0,use_server_dns_scene:"cold_start_stage",source:4,video_platform:3}},e,"\u64AD\u653E\u89E3\u6790",r=>(tzr(r,t),r))}async function ezr(t,e,r,n,i,s){await P_e(n);let a=(0,Omt.gzipSync)(JSON.stringify(r)),o="";for(let c=0;c<2;c+=1){let{url:u,headers:l,deviceId:x}=Dts(a,t,e),d=await Dz(u,{method:"POST",data:a,headers:l}),f=Fm(d.data),p=d.status===401||d.status===403;if(o=`HTTP ${d.status}`,d.status===200)if(!Pi(d.data))o+=`\uFF0C\u54CD\u5E94\u4F53\u4E3A\u7A7A\uFF08\u672A\u8FD4\u56DE${t===zGr?"\u8BE6\u60C5":"\u64AD\u653E"}\u6570\u636E\uFF09`,p=!0;else if(!f||typeof f!="object"||Array.isArray(f))o+="\uFF0C\u54CD\u5E94\u4E0D\u662F\u6709\u6548\u7684 JSON \u5BF9\u8C61";else{let h=[f.Code,f.code,f.status_code,f.BaseResp?.StatusCode].map(Number).find(m=>Number.isFinite(m)&&m!==0);if(h!==void 0)o+=`\uFF0C\u4E1A\u52A1\u7801 ${h}`,p=[401,403,101e3].includes(h);else try{return s(f)}catch(m){o+=`\uFF0C${m.message}`}}c===0&&p&&await P_e(n,x)}throw new Error(`\u7EA2\u679C${i}\u5931\u8D25\uFF08\u5DF2\u91CD\u8BD5\uFF09\uFF1A${o}`)}function tzr(t,e){let r=t?.data||{},n=Object.hasOwn(r,"video_model")?r:r[Pi(e)];if(!n)throw new Error("video_model \u6CA1\u6709\u5BF9\u5E94\u89C6\u9891");let i=typeof n.video_model=="string"?Fm(n.video_model):n.video_model;if(!i||typeof i!="object"||Array.isArray(i))throw new Error("video_model \u5185\u5BB9\u4E3A\u7A7A\u6216\u65E0\u6548");return i}function kts(t){return typeof t=="string"?Fm(t)?.fallback_api||t:Array.isArray(t)?Pi(t[0]):Pi(t?.fallback_api)}function Ots(t){let e=[];if(!t||typeof t!="object")return e;for(let[r,n]of Object.entries(t)){let i=n&&typeof n=="object"?n:{},s=Pi(i.quality_desc||i.height||i.vheight||i.quality||r);i.main_url&&/^video_\d+$/.test(r)&&e.push({key:r,quality:s,item:i})}return e.sort((r,n)=>D_e(n.quality||n.key)-D_e(r.quality||r.key))}function Bts(t){let e=Buffer.from(Pi(t).replace(/-/g,"+").replace(/_/g,"/"),"base64");if(e.length<3)throw new Error("spade_a too short");let r=e.length-(e[0]^e[1]^e[2])+47;if(r=Math.min(r,e.length-1),r<33)throw new Error("spade_a key length invalid");let n=Buffer.from(e.subarray(1,1+r)),i=85,s=246;for(let a=0;a<r;a+=1){let o=n[a],c=a&1?i:s;a&1?i=o:s=o;let u=a.toString(2).split("1").length-1;n[a]=-21-u+(c^o)&255}return Buffer.from(n.subarray(1,33).toString("ascii"),"hex")}function Mts(t,e){let r=Pi(t);if(!r)return"";let n=Buffer.from(r,"base64");if(n.length<5)throw new Error("spade URL ciphertext too short");if(n[0]!==168||n[2]!==1||n[3]!==0)throw new Error("spade URL header format error");let i=Math.floor((n.length-4)/16)*16;if(!i)throw new Error("spade URL ciphertext has no complete block");let s=Buffer.from("4dd4c2e6b83162090e52b3c7a6733ba41cb2462b829ab58a196b39db57177524f49baf7f08e8d68d26a72e37c1a95a2f1f05a51892aef2949732b62a38aadd58","hex"),a=Es.default.createHash("sha512").update(e).digest(),o=Es.default.createHash("sha512").update(Buffer.concat([a,s])).digest(),c=Es.default.createDecipheriv("aes-128-cbc",o.subarray(0,16),o.subarray(16,32));c.setAutoPadding(!1);let u=Buffer.concat([c.update(n.subarray(4,4+i)),c.final()]);if(u.length){let l=u[u.length-1];l>=1&&l<=16&&l<=u.length&&(u=u.subarray(0,u.length-l))}for(;u.length&&u[u.length-1]===0;)u=u.subarray(0,u.length-1);return u.toString("utf8")}function rzr(t,e){if(e<0||e+8>t.length)return null;let r=t.readUInt32BE(e),n=t.toString("ascii",e+4,e+8),i=8;if(r===1){if(e+16>t.length)return null;let s=t.readBigUInt64BE(e+8);if(s>BigInt(Number.MAX_SAFE_INTEGER))return null;r=Number(s),i=16}else r===0&&(r=t.length-e);return r<i||e+r>t.length?null:{offset:e,size:r,type:n,header:i,bodyStart:e+i}}function Cb(t,e,r=0){for(let n=Math.max(0,r);n+8<=t.length;n+=1){let i=rzr(t,n);if(i?.type===e)return i}return null}function Cz(t,e,r=0){let n=Cb(t,e,r);return n?t.subarray(n.bodyStart,n.offset+n.size):null}function LGr(t,e){let r=t.readBigUInt64BE(e);if(r>BigInt(Number.MAX_SAFE_INTEGER))throw new Error("MP4 offset too large");return Number(r)}function Lts(t,e){let r=Cb(t,"stbl",e.bodyStart);if(!r)return null;let n=Cz(t,"stsz",r.bodyStart),i=Cz(t,"stsc",r.bodyStart),s=Cb(t,"stco",r.bodyStart)||Cb(t,"co64",r.bodyStart),a=Cz(t,"saiz",r.bodyStart),o=Cz(t,"saio",r.bodyStart);if(!n||!i||!s||!a||!o||n.length<12||i.length<8||a.length<9||o.length<8)return null;let c=n.readUInt32BE(4),u=n.readUInt32BE(8),l=[];if(u>1e6)throw new Error("\u7EA2\u679C MP4 \u6837\u672C\u7D22\u5F15\u8FC7\u5927");if(c)for(let S=0;S<u;S+=1)l.push(c);else for(let S=0;S<u&&12+(S+1)*4<=n.length;S+=1)l.push(n.readUInt32BE(12+S*4));if(l.length!==u)return null;let x=s.bodyStart+8<=s.offset+s.size?t.readUInt32BE(s.bodyStart+4):0,d=[];for(let S=0;S<x;S+=1){let C=s.bodyStart+8+S*(s.type==="co64"?8:4);if(C+(s.type==="co64"?8:4)>s.offset+s.size)return null;d.push(s.type==="co64"?LGr(t,C):t.readUInt32BE(C))}let f=i.readUInt32BE(4),p=[];for(let S=0;S<f;S+=1){let C=8+S*12;if(C+8>i.length)return null;p.push({firstChunk:i.readUInt32BE(C),samplesPerChunk:i.readUInt32BE(C+4)})}let h=d.map((S,C)=>{let T=0;for(let P of p)P.firstChunk<=C+1&&(T=P.samplesPerChunk);return T}),m=a[4],g=a.readUInt32BE(5),b=[];if(g!==u||a.readUInt32BE(0)&16777215||o.readUInt32BE(0)&16777215)throw new Error("\u7EA2\u679C MP4 \u8F85\u52A9\u7D22\u5F15\u683C\u5F0F\u4E0D\u652F\u6301");if(m)for(let S=0;S<g;S+=1)b.push(m);else for(let S=0;S<g&&9+S<a.length;S+=1)b.push(a[9+S]);if(b.length!==g||b.some(S=>S!==8))throw new Error("\u7EA2\u679C MP4 \u52A0\u5BC6\u6837\u672C\u683C\u5F0F\u4E0D\u652F\u6301");let A=o.readUInt32BE(0)>>>24===1?8:4;if(!o.readUInt32BE(4)||8+A>o.length)return null;let I=A===8?LGr(o,8):o.readUInt32BE(8);return{sizes:l,offsets:d,samplesPerChunk:h,auxOffset:I,auxSizes:b,sampleCount:u}}function Uts(t,e){let r=[];for(let n of e){let i=0,s=0,a=n.auxSizes.reduce((c,u)=>c+Math.max(u,8),0);if(n.auxOffset<0||n.auxOffset+a>t.length)throw new Error("MP4 auxiliary data out of range");let o=t.subarray(n.auxOffset,n.auxOffset+a);for(let c=0;c<n.offsets.length&&i<n.sampleCount;c+=1){let u=n.offsets[c],l=n.samplesPerChunk[c]||0;for(let x=0;x<l&&i<n.sampleCount;x+=1){let d=n.sizes[i],f=Math.max(n.auxSizes[i]||8,8);if(u+d>Number.MAX_SAFE_INTEGER||s+f>o.length)throw new Error("MP4 sample index out of range");let p=Buffer.alloc(16);o.copy(p,0,s,s+Math.min(8,f)),r.push({start:u,end:u+d,iv:p}),u+=d,i+=1,s+=f}}if(i!==n.sampleCount)throw new Error("\u7EA2\u679C MP4 \u6837\u672C\u7D22\u5F15\u4E0D\u5B8C\u6574")}return r.sort((n,i)=>n.start-i.start)}function $ts(t){let e=0;for(;(e=t.indexOf(Buffer.from("sinf"),e))>=0;){if(e<4){e+=4;continue}let r=t.readUInt32BE(e-4),n=e-4+r;r>=8&&r<5e4&&n<=t.length?(t.write("free",e,"ascii"),t.fill(0,e+4,n),e=n):e+=4}}function Fts(t,e){let n=(t.readBigUInt64BE(0)<<64n|t.readBigUInt64BE(8))+BigInt(e)&(1n<<128n)-1n,i=Buffer.alloc(16);return i.writeBigUInt64BE(n>>64n,0),i.writeBigUInt64BE(n&(1n<<64n)-1n,8),i}function qts(t,e,r,n){let i=Buffer.from(t),s=e+i.length;if(e<n.header.length&&n.header.copy(i,0,e,Math.min(s,n.header.length)),!r)return i;let a=0;for(;a<n.samples.length&&n.samples[a].end<=e;)a+=1;for(;a<n.samples.length;a+=1){let o=n.samples[a];if(o.start>=s)break;let c=Math.max(e,o.start),u=Math.min(s,o.end);if(c>=u)continue;let l=c-o.start,x=Math.floor(l/16),d=l%16,f=Es.default.createDecipheriv("aes-128-ctr",r,Fts(o.iv,x));d&&f.update(Buffer.alloc(d)),Buffer.concat([f.update(i.subarray(c-e,u-e)),f.final()]).copy(i,c-e)}return i}var nzr={meta:{key:"hongguo",name:"\u7EA2\u679C",type:3},api:async t=>{t.post("/init",async()=>({})),t.post("/home",Hes),t.post("/category",Ves),t.post("/detail",Ges),t.post("/search",zes),t.post("/play",Jes),t.head("/proxy/:vid/:quality/video.mp4",BGr),t.get("/proxy/:vid/:quality/video.mp4",BGr)}};
/* ===== 红果增强补丁（借鉴 hongguo_glass_v24 / hongguo_local 的 5 项能力）=====
 * 追加在 module.exports = nzr 之前，覆盖压缩体顶层函数绑定，不改压缩体本身。
 * 由 tools/build-hongguo.cjs 读取本文件自动注入，重新生成不丢。
 *
 * 1) H.264 兼容优先：Ots 附加 codec 字段，H.264 档排前（兼容老手机/盒子）
 * 2) 封面签名 URL 过期检测：提前 30s 判定过期，转稳定 byteimg 缩略图
 * 3) 分级超时：video_model/detail 85s，分类/榜单/搜索 45s，其余 30s（显式 timeout 优先）
 * 4) 弹幕：去掉 extra.nodanmu，配合 router.js 注入内置红果弹幕源
 * 5) 详情/播放空响应风控自愈：Dz 层空响应跨窗口重试 + P_e 层真实换设备重试
 */
(function () {
  // 1) H.264 兼容优先
  const _Ots = Ots;
  const hgCodec = (c) => /^(h264|avc1|avc)$/i.test(String(c || '')) ? 'h264'
    : /^(bytevc1|hevc|h265|hev1)$/i.test(String(c || '')) ? 'hevc' : '';
  Ots = function (t) {
    const rows = _Ots(t);
    for (const r of rows) r.codec = hgCodec(r && r.item && r.item.codec_type);
    // 存在 H.264 档时将其整体排前（客户端首条线路默认兼容），同档内分辨率降序；
    // 全为 bytevc1(HEVC) 时退化为原始分辨率降序，无回归。
    if (rows.some((r) => r.codec === 'h264')) {
      rows.sort((a, b) =>
        (b.codec === 'h264' ? 1 : 0) - (a.codec === 'h264' ? 1 : 0)
        || D_e(b.quality || b.key) - D_e(a.quality || a.key));
    }
    return rows;
  };

  // 2) 封面签名 URL 过期检测
  const _jes = jes;
  const hgExpiry = (u) => {
    try {
      const q = new URL(u).searchParams;
      for (const k of ['x-expires', 'X-Expires', 'x-signature-expires', 'Expires', 'expires']) {
        const v = q.get(k);
        if (v && /^\d+$/.test(v)) {
          const n = Number(v);
          return n < 1e12 ? n * 1000 : n; // 秒级时间戳转毫秒
        }
      }
    } catch (_) {}
    return 0;
  };
  jes = function (t) {
    const raw = jGr(t);
    const exp = hgExpiry(raw);
    // 签名即将过期（含 30s 提前量）时，剥离签名转稳定 byteimg 缩略图，避免客户端缓存图失效
    if (exp && exp < Date.now() + 30000) {
      const m = String(raw).match(/^https?:\/\/p\d+-reading-sign\.fqnovelpic\.com(\/novel-pic\/[^~?#]+)/i);
      if (m) return `https://p3-novel.byteimg.com${m[1]}~tplv-shrink:640:0.jpeg`;
    }
    return _jes(t);
  };

  // 3) 分级超时 + 播放/媒体请求网络抖动重试（显式 e.timeout 仍优先）
  const _Dz = Dz;
  Dz = async function (t, e = {}) {
    const u = String(t || '');
    const grade = /video_model|video_detail/i.test(u) ? 85000
      : /\/category\/|\/rank\/|search\/tab|device_register/i.test(u) ? 45000 : 30000;
    const opts = { timeout: grade, ...e };
    // 播放模型 / CDN Range 分片遇到网络层抖动（超时/连接重置）时重试 1 次，
    // 兜底偶发 loading failed；不重试业务 HTTP 状态码（由 ezr/Tmt/Bmt 各自处理），
    // 也不对设备注册/签名接口重试以免放大风控。
    const media = /video_model|video_detail/i.test(u) || e.responseType === 'arraybuffer' || !!e.headers?.Range;
    try {
      return await _Dz(t, opts);
    } catch (err) {
      const msg = String(err?.message || err?.code || '');
      if (!media || !/NETWORK_ERROR|ETIMEDOUT|ECONNRESET|ECONNABORTED|timeout|aborted|socket hang up/i.test(msg)) throw err;
      await new Promise((r) => setTimeout(r, 150));
      return _Dz(t, opts);
    }
  };

  // 4) 弹幕：移除 client 侧 nodanmu 标记，放行 router.js 注入的红果弹幕
  const _Jes = Jes;
  Jes = async function (t) {
    const r = await _Jes(t);
    if (r && r.extra && 'nodanmu' in r.extra) delete r.extra.nodanmu;
    return r;
  };

  // 5) 详情/播放空响应风控自愈：
  //    根因：红果 video_detail / video_model 偶发返回 HTTP 200 但响应体为空（短时风控），
  //    ezr 首轮空响应后虽会调 P_e(n, oldDeviceId) 请求换设备重试，但原 P_e 里 MGr 一次性
  //    置位后跳过重新注册，导致重试仍是同一被风控设备、且两轮挤在同一瞬间，用户点开即
  //    「拉不到视频」（health 记录：红果详情获取失败（已重试）：HTTP 200，响应体为空）。
  //    修复（均只在空响应/换设备时触发，正常请求零开销）：
  //      a) Dz 层对 video_detail/video_model 的 HTTP 200 空响应延迟 200ms 换签名重试 1 次；
  //      b) P_e 层收到「换掉当前 device_id」请求时，先延迟 250ms 跨过风控窗口，
  //         再强制 its() 重新注册新设备并落盘，让 ezr 第二轮真正换身份重试。
  const _DzEmpty = Dz;
  Dz = async function (t, e = {}) {
    const u = String(t || '');
    const r = await _DzEmpty(t, e);
    if (r && r.status === 200 && !(r.data && String(r.data).trim()) && /video_model|video_detail/i.test(u)) {
      await new Promise((res) => setTimeout(res, 200));
      return _DzEmpty(t, e);
    }
    return r;
  };

  const _P_e = P_e;
  P_e = async function (t, e = "") {
    if (e && Rz(e) && e === Fs.device_id) {
      await new Promise((res) => setTimeout(res, 250));
      try {
        const fresh = await its();
        if (fresh && Rz(fresh.device_id) && Rz(fresh.iid)) {
          Fs = {...Fs, ...fresh};
          try { await t.db?.push(`${t.prefix}/device`, fresh); } catch (_) {}
          return;
        }
      } catch (_) { /* 换设备失败则回退原逻辑 */ }
    }
    return _P_e(t, e);
  };

  // 6) 设备注册域名 log.snssdk.com 的 DNS 自愈：
  //    本机系统 DNS 对 log.snssdk.com 的 CNAME 链（bytedns1→kunlunhuf→queniuyk）
  //    解析失败报 ENOTFOUND，导致 its() 设备注册失败、detail 直接报「红果请求失败：ENOTFOUND」。
  //    修复：Dz 层对 log.snssdk.com 用阿里/腾讯 DoH 解析真实 A 记录，注入 config.lookup
  //    绑定真实 IP（仅对该域名生效），多 IP 逐个 failover；正常请求零开销。
  const _DzLog = Dz;
  const hgDns = require("node:dns");
  const LOG_DOH = {ips: [], at: 0};
  async function logDohIps() {
    if (LOG_DOH.ips.length && Date.now() - LOG_DOH.at < 60000) return LOG_DOH.ips;
    for (const u of ["https://223.5.5.5/resolve", "https://223.6.6.6/resolve", "https://doh.pub/dns-query"]) {
      try {
        const r = await we.get(u, {params: {name: "log.snssdk.com", type: "A"},
          headers: {Accept: "application/dns-json"}, timeout: 4000, proxy: false, validateStatus: () => true});
        const j = typeof r.data === "string" ? JSON.parse(r.data) : (r.data || {});
        const ips = (Array.isArray(j.Answer) ? j.Answer : [])
          .filter((a) => Number(a.type) === 1 && /^\d+\.\d+\.\d+\.\d+$/.test(String(a.data || "")))
          .map((a) => a.data);
        if (ips.length) { LOG_DOH.ips = ips; LOG_DOH.at = Date.now(); return ips; }
      } catch (_) {}
    }
    return LOG_DOH.ips || [];
  }
  function logLookup(ip) {
    return (hostname, options, cb) => {
      if (typeof options === "function") { cb = options; options = {}; }
      options = options || {};
      if (String(hostname).toLowerCase() === "log.snssdk.com") {
        if (options.all) return cb(null, [{address: ip, family: 4}]);
        return cb(null, ip, 4);
      }
      return hgDns.lookup(hostname, options, cb);
    };
  }
  Dz = async function (t, e = {}) {
    const u = String(t || "");
    if (!/log\.snssdk\.com/i.test(u)) return _DzLog(t, e);
    let ips = await logDohIps();
    if (!ips.length) ips = ["39.130.166.132", "36.147.3.164", "39.130.166.134", "111.47.223.51"];
    let lastErr;
    for (const ip of ips.slice(0, 6)) {
      try {
        return await _DzLog(t, {...e, lookup: logLookup(ip), family: 4});
      } catch (err) {
        lastErr = err;
        if (!/ENOTFOUND|EAI_AGAIN|ETIMEDOUT|ECONNRESET|NETWORK_ERROR|ECONNABORTED/i.test(String(err?.message || err?.code || ""))) throw err;
      }
    }
    throw lastErr;
  };

  // 7) 详情接口切换到 v5 GET 签名体系：
  //    上游 2026-11-23 起旧 V4 x-gorgon/旧 medusa 打 /novel/player/video_detail/v1/
  //    返回 HTTP 200 空体（content-length: 0, server: volc-dcdn, x-dsa-origin-status: 200），
  //    导致 detail 一直「拉不到剧集」。参考「红果弹幕版.py」的 v5 链路，
  //    GET /reading/bookapi/video_tab/video_detail/v1/ + X-Helios + X-Medusa(field 21=312)
  //    可直接复用猫源已有持久化设备（Fs.device_id/iid）拿到完整剧集列表，
  //    返回结构与原 Ges 解析完全一致；v5 失败时回退原 V4 链路兜底。
  const _Ges = Ges;
  const v5Sign = require("./hongguo-v5-sign.cjs");
  const V5_DETAIL_API = "https://api5-normal-sinfonlineb.fqnovel.com/reading/bookapi/video_tab/video_detail/v1/";
  const V5_DETAIL_UA = "com.phoenix.read/73932 (Linux; U; Android 16; zh_CN; 25053RT47C; Build/BP2A.250605.031.A3; Cronet/TTNetVersion:04657795 2026-01-23 QuicVersion:c67e9834 2025-09-08)";
  async function v5DetailJson(seriesId, t) {
    if (!/^\d+$/.test(String(Fs.device_id || "")) || !/^\d+$/.test(String(Fs.iid || ""))) {
      try {
        const fresh = await its();
        if (fresh && Rz(fresh.device_id) && Rz(fresh.iid)) {
          Fs = {...Fs, ...fresh};
          try { await t.db?.push(`${t.prefix}/device`, fresh); } catch (_) {}
        }
      } catch (_) {}
    }
    const values = {
      aid: "8662", app_name: "novelread",
      version_code: "73932", version_name: "7.3.9.32",
      update_version_code: "73932", manifest_version_code: "73932",
      os: "android", ssmix: "a", channel: "update_64",
      device_platform: "android", device_type: "25053RT47C",
      device_brand: "Redmi", os_version: "16", os_api: "36",
      ac: "wifi", language: "zh", host_abi: "arm64-v8a",
      device_id: String(Fs.device_id || ""), iid: String(Fs.iid || ""),
      video_series_id: String(seriesId), vs_id_type: "1", source: "7",
    };
    const url = V5_DETAIL_API + "?" + v5Sign.encodeV5Query(values);
    const ts = Math.floor(Date.now() / 1000);
    const who = {
      device_id: values.device_id, os_version: "16", device_type: "25053RT47C",
      channel: "update_64", version_name: "7.3.9.32",
    };
    const headers = {
      "User-Agent": V5_DETAIL_UA, "Accept": "application/json",
      "X-Khronos": String(ts),
      "X-SS-STUB": v5Sign.md5(Buffer.alloc(0)).toString("hex").toUpperCase(),
      "X-Helios": v5Sign.heliosV5(ts),
      "X-Medusa": v5Sign.medusaV5(url, null, ts, who),
    };
    const r = await Dz(url, {headers, method: "GET", timeout: 20000});
    if (r.status !== 200 || !String(r.data || "").trim()) throw new Error("v5 详情空响应");
    const j = Fm(r.data);
    if (!j || !j?.data?.video_data || !Array.isArray(j.data.video_data.video_list)) {
      throw new Error("v5 详情结构无效");
    }
    return j;
  }
  Ges = function (t) {
    let e = t.body?.id, r = Pi(Array.isArray(e) ? e[0] : e);
    if (!/^\d+$/.test(r)) return {list: []};
    return fS(lS, `detail:${r}`, async () => {
      let n;
      try {
        n = await v5DetailJson(r, t);
      } catch (_) {
        n = await ezr(zGr, {series_id: r}, {}, t.server, "详情获取", (x) => x);
      }
      let i = n?.data?.video_data;
      if (!Array.isArray(i?.video_list)) throw new Error("剧集详情结构无效");
      let s = [...new Set(i.video_list.filter((o) => /^\d+$/.test(Pi(o?.vid)))
        .sort((o, c) => Number(o.vid_index || 0) - Number(c.vid_index || 0))
        .map((o) => Pi(o.vid)))];
      if (!s.length) throw new Error("详情没有有效剧集");
      let a = Mmt({...i, series_id: r, tags: Fm(i.category_schema)});
      return a.vod_actor = (Array.isArray(i.celebrities) ? i.celebrities : [])
        .map((o) => Pi(o?.nickname)).filter(Boolean).join("/"),
        a.vod_play_from = "红果",
        a.vod_play_url = s.map((o, c) => `第${c + 1}集$${o}`).join("#"),
        {list: [a]};
    });
  };

  // 8) 播放改用官网明文 fallback 通道 + 原链兜底：
  //    App 取流口 video_model 被上游风控（HTTP 200 空体，x-dsa-origin-status: 200），
  //    而官网 hongguoduanju.com 的 /api/video/protected/fallback-play-info 可直接
  //    返回未加密的 H.264 + AAC 合并 mp4（无需 a_bogus/msToken 签名，只需 item_id=vid），
  //    206 Range 正常、无需 Referer。该通道按剧灰度开放（多数剧前 3~5 集可播，
  //    其余集返回 403 public_fallback_unavailable）。
  //    策略：优先直出官网明文 mp4（最快、不占本源代理）；失败则回退原 VGr 播放主链
  //    （上游或网络恢复时自动生效）；都失败再给出明确提示。
  const _JesPlay = Jes;
  const HG_FALLBACK_API = "https://hongguoduanju.com/api/video/protected/fallback-play-info?aid=8662";
  const HG_WEB_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  async function hgFallbackUrl(vid) {
    try {
      const r = await Dz(HG_FALLBACK_API, {
        method: "POST",
        data: JSON.stringify({item_id: vid, force_refresh: false}),
        headers: {
          "User-Agent": HG_WEB_UA,
          "Content-Type": "application/json",
          "Referer": "https://hongguoduanju.com/",
          "X-Xs-From-Web": "1",
        },
        timeout: 12000,
      });
      if (r && r.status === 200) {
        const j = Fm(r.data);
        const u = j && j.main_url;
        if (j?.base_resp?.StatusCode === 0 && typeof u === "string" && /^https?:\/\//.test(u)) return u;
      }
    } catch (_) {}
    return "";
  }
  Jes = async function (t) {
    const e = Pi(t.body?.id);
    if (/^\d+$/.test(e)) {
      const u = await hgFallbackUrl(e);
      if (u) return {parse: 0, url: ["高清", u], extra: {}};
    }
    try {
      return await _JesPlay(t);
    } catch (err) {
      const msg = String(err?.message || err || "");
      if (/响应体为空|未返回播放数据|HTTP 200/.test(msg)) {
        throw new Error("红果该集官网试看未开放且 App 取流口被风控，请稍后再试或切换网络");
      }
      throw err;
    }
  };
})();

module.exports = nzr;
