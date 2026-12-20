import os from 'os'

/**
 * 本机局域网地址探测。
 *
 * 原实现照搬了 macOS 的写法，只查 en0/en1/en2：
 * 在 Windows 上这三块网卡根本不存在，于是一直回退到 127.0.0.1，
 * 结果 /config 下发的弹幕/配置地址只有本机能用，电视盒、手机这些跨设备全废。
 *
 * 这里改成遍历全部网卡：
 *   1. 跳过 internal / 非 IPv4 / APIPA(169.254.x.x) 地址；
 *   2. 先挑物理网卡（以太网、Wi-Fi、en0~en2），虚拟网卡（VMware、Hyper-V、Docker、WSL、VPN 等）排后面；
 *   3. 都挑不到再退回第一块可用网卡，最后才是 127.0.0.1。
 * 需要固定地址时由调用方传 preferred（配置项 danmu.service.host），不再硬编码网卡名。
 */

const VIRTUAL_PATTERNS = [
    /virtual/i, /vmware/i, /virtualbox/i, /hyper-?v/i, /vethernet/i, /docker/i, /wsl/i,
    /loopback/i, /bluetooth/i, /\btap\b/i, /\btun\b/i, /zerotier/i, /tailscale/i, /hamachi/i,
    /npcap/i, /vboxnet/i, /\butun\b/i, /ppp/i,
    // 代理/加速类虚拟网卡：这类地址（常见 10.x）不是局域网，电视盒根本连不上
    /karing/i, /clash/i, /mihomo/i, /wireguard/i, /openvpn/i, /\bvpn\b/i, /surge/i, /sing-?box/i,
]

const PHYSICAL_PATTERNS = [
    /^以太网/i, /^本地连接/i, /^无线局域网/i, /^无线网络/i, /^wi-?fi/i, /wireless/i,
    /^ethernet/i, /^eth\d/i, /^wlan\d/i, /^en[0-9]$/i, /^enp/i,
]

const isUsableIPv4 = (info) => {
    if (!info) return false
    if (info.internal) return false
    // Node 18 之后 family 可能是数字 4
    if (!(info.family === 'IPv4' || info.family === 4)) return false
    if (typeof info.address !== 'string') return false
    if (/^169\.254\./.test(info.address)) return false
    return true
}

/** 列出所有可用 IPv4 地址，按「物理网卡优先」排好序 */
export const listIPv4 = () => {
    const interfaces = os.networkInterfaces() || {}
    const result = []
    for (const [name, infos] of Object.entries(interfaces)) {
        for (const info of infos || []) {
            if (!isUsableIPv4(info)) continue
            result.push({
                name,
                address: info.address,
                virtual: VIRTUAL_PATTERNS.some(pattern => pattern.test(name)),
                physical: PHYSICAL_PATTERNS.some(pattern => pattern.test(name)),
            })
        }
    }
    const score = (item) => (item.physical ? 0 : item.virtual ? 2 : 1)
    return result.sort((a, b) => score(a) - score(b))
}

/**
 * 取本机地址。
 * @param {string} [preferred] 配置里指定的地址（可以是 IP，也可以是域名）
 */
export const getIPAddress = function (preferred) {
    const candidates = listIPv4()
    const override = String(preferred || '').trim()
    if (override) {
        const hit = candidates.find(item => item.address === override)
        return hit ? hit.address : override
    }
    if (!candidates.length) return '127.0.0.1'
    return candidates[0].address
}

/** 调试用：配置页/日志里能看清为什么选了这个地址 */
export const getIPAddressInfo = function (preferred) {
    return {
        current: getIPAddress(preferred),
        interfaces: listIPv4(),
    }
}
