import axios from "axios";
import qs from "qs"
import JSONbig from 'json-bigint'
import crypto from 'crypto'
import {maskAccount, maskCookie} from './mask.js';
import {TIMEOUT_LONG} from './timeouts.js';

let db
let localData = {}
const ENV = {
  set(key, value) {
    localData[key] = value
    db.push(`/tyi/${key}`, value);
  },
  get(key) {
    return localData[key]
  }
}

const _fetch = (url, options = {}) => {
  // 设置默认方法为 'GET'
  const method = options.method || 'GET';
  const headers = options.headers || {};

  return axios({
    method: method,
    url: url,
    headers: headers,
    // 天翼域名走本机代理容易被改写/超时，网盘请求统一直连
    proxy: false,
    // axios 默认在响应中包含整个 response 对象，类似 fetch 的行为
    transformResponse: [(data) => data], // 保留原始响应，不自动解析 JSON
  }).then(response => ({
    ok: response.status === 200,
    status: response.status,
    statusText: response.statusText,
    url: response.config.url,
    text: () => Promise.resolve(response.data),
    json: () => Promise.resolve(JSON.parse(response.data)),
    headers: response.headers,
  })).catch(error => {
    if (error.response) {
      // 请求已发出，服务器用状态码答复但不在 2xx 范围
      return {
        ok: false,
        status: error.response.status,
        statusText: error.response.statusText,
        url: error.config.url,
        text: () => Promise.resolve(error.response.data),
        json: () => Promise.resolve(JSON.parse(error.response.data)),
        headers: error.response.headers,
      };
    } else if (error.request) {
      // 请求已发出但没有收到响应
      return {
        ok: false,
        status: 0,
        statusText: 'No response received',
        text: () => Promise.resolve(''),
        json: () => Promise.reject(new Error('No response received')),
      };
    } else {
      // 发送请求时出了点问题
      return Promise.reject(error);
    }
  });
}
const JsonBig = JSONbig({storeAsString: true});
class JSEncrypt {
  publicKey = null
  setPublicKey(key) {
    this.publicKey = key
  }
  encrypt(plainText) {
    const buffer = Buffer.from(plainText, 'utf8');
    const encrypted = crypto.publicEncrypt(
      {
        key: this.publicKey,
        padding: crypto.constants.RSA_PKCS1_PADDING
      },
      buffer
    );
    return encrypted.toString('base64');
  }
}

export const initCloud = async (req) => {
  db = req.server.db
  localData = await db.getObjectDefault(`/tyi`, {})
}

class CloudDrive {
  constructor() {
    this.regex = /https?:\/\/cloud\.189\.cn\/web\/share\?code=([^&]+)/;//https://cloud.189.cn/web/share?code=qI3aMjqYRrqa
    this.config = {
      clientId: '538135150693412',
      model: 'KB2000',
      version: '9.0.6',
      pubKey: 'MIGfMA0GCSqGSIb3DQEBAQUAA4GNADCBiQKBgQCZLyV4gHNDUGJMZoOcYauxmNEsKrc0TlLeBEVVIIQNzG4WqjimceOj5R9ETwDeeSN3yejAKLGHgx83lyy2wBjvnbfm/nLObyWwQD/09CmpZdxoFYCH6rdDjRpwZOZ2nXSZpgkZXoOBkfNXNxnN74aXtho2dqBynTw3NFTWyQl8BQIDAQAB',
    };
    this.headers = {
      'User-Agent': `Mozilla/5.0 (Linux; U; Android 11; ${this.config.model} Build/RP1A.201005.001) AppleWebKit/537.36 (KHTML, like Gecko) Version/4.0 Chrome/74.0.3729.136 Mobile Safari/537.36 Ecloud/${this.config.version} Android/30 clientId/${this.config.clientId} clientModel/${this.config.model} clientChannelId/qq proVersion/1.0.6`,
      'Referer': 'https://m.cloud.189.cn/zhuanti/2016/sign/index.jsp?albumBackupOpened=1',
      'Accept-Encoding': 'gzip, deflate',
    };
    this.api = 'https://cloud.189.cn/api',
      this.shareCode = '';
    this.accessCode = '';
    this.shareId = '';
    this.shareMode = '';
    this.isFolder = '';
    this.index = 0;
  }

  // 初始化方法，加载本地配置
  async init() {
    if (this.account) {
      console.log('天翼账号已读取：' + maskAccount(this.account))
    }
    if (this.password) {
      console.log('天翼密码已读取（不打印内容）')
    }
    if (this.cookie) {
      console.log('天翼cookie已读取：' + maskCookie(this.cookie))
    } else {
      ENV.set('cloud_cookie', await this.login(this.account, this.password))
    }
  }

  get account() {
    return ENV.get('cloud_account')
  }

  get password() {
    return ENV.get('cloud_password')
  }

  get cookie() {
    return ENV.get('cloud_cookie')
  }

  async login(uname, passwd) {
    try {
      let resp = await axios.post('https://open.e.189.cn/api/logbox/config/encryptConf.do?appId=cloud', null, {proxy: false});
      let pubKey = resp.data.data.pubKey;
      resp = await axios.get('https://cloud.189.cn/api/portal/loginUrl.action?redirectURL=https://cloud.189.cn/web/redirect.html?returnURL=/main.action', {proxy: false});
      // 获取最后请求url中的参数reqId和lt
      let Reqid = resp.request.path.match(/reqId=(\w+)/)[1];
      let Lt = resp.request.path.match(/lt=(\w+)/)[1];
      let tHeaders = {
        "Content-Type": "application/x-www-form-urlencoded",
        'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64; rv:74.0) Gecko/20100101 Firefox/76.0',
        'Referer': 'https://open.e.189.cn/', Lt, Reqid,
      };
      let data = {version: '2.0', appKey: 'cloud'};
      resp = await axios.post('https://open.e.189.cn/api/logbox/oauth2/appConf.do', qs.stringify(data), {headers: tHeaders, proxy: false});
      let returnUrl = resp.data.data.returnUrl;
      let paramId = resp.data.data.paramId;
      const keyData = `-----BEGIN PUBLIC KEY-----\n${pubKey}\n-----END PUBLIC KEY-----`;
      const jsencrypt = new JSEncrypt();
      jsencrypt.setPublicKey(keyData);
      const enUname = Buffer.from(jsencrypt.encrypt(uname), 'base64').toString('hex');
      const enPasswd = Buffer.from(jsencrypt.encrypt(passwd), 'base64').toString('hex');
      data = {
        appKey: 'cloud',
        version: '2.0',
        accountType: '01',
        mailSuffix: '@189.cn',
        validateCode: '',
        returnUrl,
        paramId,
        captchaToken: '',
        dynamicCheck: 'FALSE',
        clientType: '1',
        cb_SaveName: '0',
        isOauth2: false,
        userName: `{NRP}${enUname}`,
        password: `{NRP}${enPasswd}`,
      };
      resp = await axios.post('https://open.e.189.cn/api/logbox/oauth2/loginSubmit.do', qs.stringify(data), {
        headers: tHeaders,
        proxy: false,
        validateStatus: null
      });
      if (!resp.data?.toUrl) {
        const msg = resp.data?.msg || resp.data?.message || resp.data?.error || resp.data?.resultDesc;
        throw new Error(msg ? `天翼登录失败：${msg}` : '天翼登录失败：账号密码错误或触发了验证码');
      }
      const jar = new Map();
      const absorb = list => {
        if (!Array.isArray(list)) return;
        list.forEach(line => {
          const kv = String(line).split(';')[0];
          const i = kv.indexOf('=');
          if (i > 0) jar.set(kv.slice(0, i).trim(), kv.slice(i + 1).trim());
        });
      };
      absorb(resp.headers['set-cookie']);
      resp = await axios.get(resp.data.toUrl, {
        headers: {...this.headers, Cookie: [...jar].map(([k, v]) => `${k}=${v}`).join('; ')},
        proxy: false,
        maxRedirects: 0,
        validateStatus: null,
        timeout: TIMEOUT_LONG,
      });
      absorb(resp.headers['set-cookie']);
      const cookies = [...jar].map(([k, v]) => `${k}=${v}`).join('; ');
      if (!jar.size) throw new Error('天翼登录未返回有效 Cookie，请检查账号或验证码要求');
      ENV.set('cloud_cookie', cookies);
      return cookies;
    } catch (error) {
      console.error('Error during login:', error?.response?.data || error.message);
      throw new Error(error?.response?.data?.msg || error?.message || '天翼登录请求失败');
    }
  }

  async getShareID(url, accessCode) {
    const matches = this.regex.exec(url);
    if (matches && matches[1]) {
      this.shareCode = matches[1];
      const accessCodeMatch = this.shareCode.match(/访问码：([a-zA-Z0-9]+)/);
      this.accessCode = accessCodeMatch ? accessCodeMatch[1] : '';
    } else {
      const matches_ = url.match(/https?:\/\/cloud\.189\.cn\/t\/([^&]+)/);
      this.shareCode = matches_ ? matches_[1] : null;
      const accessCodeMatch = (this.shareCode || '').match(/访问码：([a-zA-Z0-9]+)/);
      this.accessCode = accessCodeMatch ? accessCodeMatch[1] : '';
    }
    // 站源正文常把访问码单独写在链接后，pan-sites 会拼成 accessCode=xxx
    try {
      const u = new URL(url);
      const fromQuery = u.searchParams.get('accessCode') || u.searchParams.get('pwd') || u.searchParams.get('password');
      if (fromQuery) this.accessCode = fromQuery;
    } catch (_) {}
    if (accessCode) {
      this.accessCode = accessCode
    }
  }

  async getShareData(shareUrl, accessCode) {
    let file = {}
    let fileData = []
    let fileId = await this.getShareInfo(shareUrl, accessCode)
    if (fileId) {
      let fileList = await this.getShareList(fileId);
      if (fileList && Array.isArray(fileList)) {
        await Promise.all(fileList.map(async (item) => {
          if (!(item.name in file)) {
            file[item.name] = [];
          }
          const fileData = await this.getShareFile(item.id);
          if (fileData && fileData.length > 0) {
            file[item.name].push(...fileData);
          }
        }));
      } else {
        const root = await this.getShareFile(fileId)
        if (Array.isArray(root)) file['root'] = root
      }
    }
    // 过滤掉空数组和失效项
    for (let key in file) {
      if (!Array.isArray(file[key]) || file[key].length === 0) {
        delete file[key];
      }
    }
    // 如果 file 对象为空，重新获取 root 数据并过滤空数组
    if (Object.keys(file).length === 0) {
      const root = await this.getShareFile(fileId);
      if (Array.isArray(root)) {
        file['root'] = root.filter(item => item && Object.keys(item).length > 0);
      }
    }
    Object.keys(file).forEach(key => {
      file[key] = file[key].map(item => {
        return {
          vod_id: [item.fileId, item.shareId].join('*'),
          vod_name: item.name,
          vod_size: item.size,
        }
      })
    })
    return file;
  }

  async getShareInfo(shareUrl, accessCode) {
    if (shareUrl.startsWith('http')) {
      await this.getShareID(shareUrl, accessCode);
    } else {
      this.shareCode = shareUrl;
    }
    try {
      if (accessCode) {
        let check = await axios.get(`${this.api}/open/share/checkAccessCode.action?shareCode=${this.shareCode}&accessCode=${this.accessCode}`, {
          proxy: false,
          headers: {
            'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
            'accept': 'application/json;charset=UTF-8',
            'accept-encoding': 'gzip, deflate, br, zstd',
            'accept-language': 'zh-CN,zh;q=0.9',
          }
        })
        if (check.status === 200) {
          this.shareId = check.data.shareId;
        }
        let resp = await axios.get(`${this.api}/open/share/getShareInfoByCodeV2.action?key=noCache&shareCode=${this.shareCode}`,
          {
            proxy: false,
            headers: {
              'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              'accept': 'application/json;charset=UTF-8',
              'accept-encoding': 'gzip, deflate, br, zstd',
              'accept-language': 'zh-CN,zh;q=0.9',
            }
          });
        let fileId = resp.data.fileId;
        this.shareMode = resp.data.shareMode;
        this.isFolder = resp.data.isFolder;
        return fileId;
      } else {
        let resp = await axios.get(`${this.api}/open/share/getShareInfoByCodeV2.action?key=noCache&shareCode=${this.shareCode}`,
          {
            proxy: false,
            headers: {
              'user-agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
              'accept': 'application/json;charset=UTF-8',
              'accept-encoding': 'gzip, deflate, br, zstd',
              'accept-language': 'zh-CN,zh;q=0.9',
            }
          });
        let fileId = resp.data.fileId;
        this.shareId = resp.data.shareId;
        this.shareMode = resp.data.shareMode;
        this.isFolder = resp.data.isFolder;
        return fileId;
      }

    } catch (error) {
      console.error('Error during getShareInfo:', error);
    }
  }

  async getShareList(fileId) {
    try {
      let videos = []
      const headers = {};
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      headers['Accept'] = 'application/json;charset=UTF-8';
      headers['Accept-Encoding'] = 'gzip, deflate, br, zstd';
      const options = {
        method: 'GET',
        headers: headers
      };
      let resp = await _fetch(`${this.api}/open/share/listShareDir.action?key=noCache&pageNum=1&pageSize=9999&fileId=${fileId}&shareDirFileId=${fileId}&isFolder=${this.isFolder}&shareId=${this.shareId}&shareMode=${this.shareMode}&iconOption=5&orderBy=lastOpTime&descending=true&accessCode=${this.accessCode}&noCache=${Math.random()}`, options)
      let json = JsonBig.parse(await resp.text());
      const data = json?.fileListAO;
      let folderList = data?.folderList
      if (!folderList) {
        return null
      }
      let names = folderList.map(item => item.name)
      let ids = folderList.map(item => item.id);
      if (folderList && folderList.length > 0) {
        names.forEach((name, index) => {
          videos.push({
            name: name,
            id: ids[index],
            type: 'folder'
          })
        });
        let result = await Promise.all(ids.map(async (id) => this.getShareList(id)))
        result = result.filter(item => item !== undefined && item !== null);
        return [...videos, ...result.flat()];
      }
    } catch (e) {
      console.error('[cloud] 请求异常:', e?.message || e)
    }
  }

  async getShareFile(fileId) {
    try {
      const headers = {};
      headers['User-Agent'] = 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36';
      headers['Accept'] = 'application/json;charset=UTF-8';
      headers['Accept-Encoding'] = 'gzip, deflate, br, zstd';
      const options = {
        method: 'GET',
        headers: headers
      };
      let resp = await _fetch(`${this.api}/open/share/listShareDir.action?key=noCache&pageNum=1&pageSize=9999&fileId=${fileId}&shareDirFileId=${fileId}&isFolder=${this.isFolder}&shareId=${this.shareId}&shareMode=${this.shareMode}&iconOption=5&orderBy=lastOpTime&descending=true&accessCode=${this.accessCode}&noCache=${Math.random()}`, options)
      let json = JsonBig.parse(await resp.text());
      let videos = []
      const data = json?.fileListAO;
      let fileList = data?.fileList
      if (!Array.isArray(fileList)) {
        return []
      }
      let filename = fileList.map(item => item.name)
      let ids = fileList.map(item => item.id);
      let count = data.fileListSize
      if (count >= 0) {
        for (let i = 0; i < count; i++) {
          if (fileList[i].mediaType === 3) {
            videos.push({
              name: filename[i],
              fileId: ids[i],
              shareId: this.shareId,
              size: fileList[i].size,
            })
          }
        }
      }
      return videos
    } catch (e) {
      console.error('[cloud] 请求异常:', e?.message || e)
    }

  }

  async getShareUrl(fileId, shareId) {
    let headers = {
      'User-Agent': 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
      'Accept': 'application/json;charset=UTF-8',
      'Accept-Encoding': 'gzip, deflate, br, zstd',
    };
    if (!this.cookie && this.account && this.password && this.index < 2) {
      console.log("正在登录，请稍等....")
      await this.login(this.account, this.password);
      console.log("登录成功,获取cookie成功")
    }
    headers['Cookie'] = this.cookie;
    try {
      let resp = await axios.get(`${this.api}/portal/getNewVlcVideoPlayUrl.action?shareId=${shareId}&dt=1&fileId=${fileId}&type=4&key=noCache`, {
        headers: headers,
        proxy: false,
      });

      let location = await axios.get(resp.data.normal.url, {
        proxy: false,
        maxRedirects: 0, // 禁用自动重定向
        validateStatus: function (status) {
          return status >= 200 && status < 400; // 只处理 2xx 和 3xx 状态码
        }
      });
      let link = '';
      if (location.status >= 300 && location.status < 400 && location.headers.location) {
        link = location.headers.location;
      } else {
        link = resp.data.normal.url;
      }
      return link;
    } catch (error) {
      if (error.response && error.response.status === 400 && this.index < 2) {
        console.log("获取播放地址失败，错误信息为：" + error.response.data)
        console.log('cookie失效，正在重新获取cookie')
        ENV.set('cloud_cookie', '');
        this.index += 1;
        return await this.getShareUrl(fileId, shareId);
      } else {
        console.error('Error during getShareUrl:', error.message, error.response ? error.response.status : 'N/A');
      }
    } finally {
      if (this.index >= 2) {
        this.index = 0; // 仅在达到最大重试次数后重置
        messageToDart({
          action: 'toast',
          opt: {
            message: '天翼账号登录失败，请前往【配置】站源进行配置',
            duration: 5
          }
        })
      }
    }
  }
}

export const Cloud = new CloudDrive();
