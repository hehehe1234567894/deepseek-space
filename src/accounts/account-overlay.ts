import fs from 'node:fs'
import { X509Certificate } from 'node:crypto'
import { BlockList, isIPv4 } from 'node:net'
import os from 'node:os'
import type { AccountOverlay } from './account-server.js'

const PRIVATE_NETWORKS = new BlockList()
PRIVATE_NETWORKS.addSubnet('10.0.0.0', 8)
PRIVATE_NETWORKS.addSubnet('172.16.0.0', 12)
PRIVATE_NETWORKS.addSubnet('192.168.0.0', 16)
PRIVATE_NETWORKS.addSubnet('100.64.0.0', 10)

export function loadAccountOverlay(address: string, certPath?: string, keyPath?: string): AccountOverlay {
  if (!isIPv4(address) || !PRIVATE_NETWORKS.check(address)) {
    throw new Error('请提供 EasyTier 的私有虚拟 IPv4 地址。')
  }
  const adapter = Object.entries(os.networkInterfaces()).find(([name, entries]) =>
    /^[A-Za-z0-9_.-]+$/.test(name) && fs.existsSync('/sys/class/net/' + name + '/tun_flags') &&
    entries?.some((entry) => entry.family === 'IPv4' && entry.address === address),
  )
  const ip = adapter?.[1]?.find((entry) => entry.family === 'IPv4' && entry.address === address)
  const prefix = Number(ip?.cidr?.split('/')[1])
  if (!Number.isInteger(prefix) || prefix < 8 || prefix > 30) {
    throw new Error('该地址尚未配置在本机虚拟网络接口上，或子网无法用于面板访问。')
  }
  if (!certPath || !keyPath) throw new Error('EasyTier 面板需要指定 --tls-cert 和 --tls-key。')
  if ((fs.statSync(keyPath).mode & 0o077) !== 0) {
    throw new Error('TLS 私钥文件权限过宽，请设为仅自己可读写。')
  }
  const cert = fs.readFileSync(certPath)
  if (!new X509Certificate(cert).checkIP(address)) throw new Error('TLS 证书不包含指定的 EasyTier 地址。')
  return { address, prefix, cert, key: fs.readFileSync(keyPath) }
}
